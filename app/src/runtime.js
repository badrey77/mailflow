/**
 * Small BPMN runtime around bpmn-engine:
 *  - loads every *.bpmn in PROCESSES_DIR
 *  - keeps running instances in memory, persists engine state to SQLite after every step
 *  - turns user tasks into rows in the `tasks` table (candidate group, form key, assignee)
 *  - recovers and resumes running instances on startup
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Engine } from 'bpmn-engine';
import { db, json, logHistory } from './db.js';
import { config } from './config.js';
import { archiveDocument } from './storage.js';

const require = createRequire(import.meta.url);
const camunda = require('camunda-bpmn-moddle/resources/camunda.json');

const definitions = new Map(); // processId -> { id, name, file, source }
const live = new Map(); // instanceId -> { engine, execution, lock, waiters }

export function loadDefinitions() {
  definitions.clear();
  for (const file of fs.readdirSync(config.processesDir).filter((f) => f.endsWith('.bpmn'))) {
    const source = fs.readFileSync(path.join(config.processesDir, file), 'utf8');
    const m = source.match(/<bpmn:process[^>]*\bid="([^"]+)"[^>]*?(?:\bname="([^"]*)")?[^>]*>/);
    if (!m) continue;
    const name = (source.match(/<bpmn:process[^>]*\bname="([^"]*)"/) || [])[1] || m[1];
    definitions.set(m[1], { id: m[1], name, file, source });
  }
  return [...definitions.values()];
}

export const listDefinitions = () => [...definitions.values()].map(({ id, name, file }) => ({ id, name, file }));
export const getDefinition = (id) => definitions.get(id);

// ---- service task implementations, referenced in BPMN as ${environment.services.<name>} ----
function makeServices(instanceId) {
  return {
    archiveDocument(executionContext, callback) {
      try {
        const docId = executionContext.environment.variables.docId;
        const archivePath = archiveDocument(docId, 'system');
        executionContext.environment.variables.archivePath = archivePath;
        callback(null, { archivePath });
      } catch (err) {
        logHistory({ instanceId, action: 'service.error', detail: err.message });
        callback(err);
      }
    },
  };
}

/** Resolve "${var}" templates in task attributes (e.g. candidateGroups="${department}"). */
function template(str, variables) {
  if (!str) return str;
  return String(str).replace(/\$\{\s*(?:environment\.variables\.)?([\w.]+)\s*\}/g, (_, key) => variables[key] ?? '');
}

function makeListener(instanceId) {
  const listener = new EventEmitter();
  listener.on('activity.wait', (api) => {
    const entry = live.get(instanceId);
    if (api.type === 'bpmn:UserTask') {
      const vars = api.environment.variables;
      const b = api.owner?.behaviour || {};
      const exists = db.prepare('SELECT id FROM tasks WHERE execution_id = ?').get(api.executionId);
      if (!exists) {
        db.prepare(`INSERT INTO tasks (instance_id, execution_id, element_id, name, form_key, candidate_group, assignee)
          VALUES (?,?,?,?,?,?,?)`).run(instanceId, api.executionId, api.id, api.name || api.id,
          b.formKey || null, template(b.candidateGroups, vars) || null, template(b.assignee, vars) || null);
        logHistory({ docId: vars.docId, instanceId, action: 'task.created', elementId: api.id, detail: api.name });
      }
    }
    entry?.waiters.splice(0).forEach((w) => w());
  });
  listener.on('activity.end', (api) => {
    logHistory({ docId: api.environment.variables.docId, instanceId, action: 'element.completed', elementId: api.id, detail: api.name || api.type });
  });
  return listener;
}

function attach(instanceId, engine, execution) {
  const entry = { engine, execution, lock: Promise.resolve(), waiters: [] };
  live.set(instanceId, entry);
  engine.once('end', () => {
    db.prepare(`UPDATE instances SET status='completed', ended_at=datetime('now') WHERE id=?`).run(instanceId);
    logHistory({ instanceId, action: 'instance.completed' });
    entry.waiters.splice(0).forEach((w) => w());
  });
  engine.once('error', (err) => {
    db.prepare(`UPDATE instances SET status='failed', error=?, ended_at=datetime('now') WHERE id=?`).run(String(err?.message || err), instanceId);
    logHistory({ instanceId, action: 'instance.failed', detail: String(err?.message || err) });
    entry.waiters.splice(0).forEach((w) => w());
  });
  return entry;
}

async function persist(instanceId) {
  const entry = live.get(instanceId);
  if (!entry) return;
  const state = await entry.engine.getState();
  db.prepare('UPDATE instances SET state=? WHERE id=?').run(JSON.stringify(state), instanceId);
  const row = db.prepare('SELECT status FROM instances WHERE id=?').get(instanceId);
  if (row.status !== 'running') live.delete(instanceId);
}

/** Serialize all operations on one instance. */
function withLock(instanceId, fn) {
  const entry = live.get(instanceId);
  if (!entry) throw Object.assign(new Error('Instance is not running'), { status: 409 });
  const run = entry.lock.then(fn, fn);
  entry.lock = run.catch(() => {});
  return run;
}

/** Wait until the engine is idle again: next wait state, end or error (or timeout). */
function settled(entry, ms = 15000) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    entry.waiters.push(() => { clearTimeout(t); setImmediate(resolve); });
  });
}

export async function startInstance(processId, variables, startedBy) {
  const def = definitions.get(processId);
  if (!def) throw Object.assign(new Error(`Unknown process ${processId}`), { status: 404 });
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO instances (id, process_id, doc_id, started_by, variables) VALUES (?,?,?,?,?)`)
    .run(id, processId, variables.docId ?? null, startedBy, JSON.stringify(variables));
  logHistory({ docId: variables.docId, instanceId: id, actor: startedBy, action: 'instance.started', detail: def.name });

  const engine = new Engine({ name: id, source: def.source, moddleOptions: { camunda }, services: makeServices(id) });
  const entry = attach(id, engine, null);
  const waiting = settled(entry);
  entry.execution = await engine.execute({ listener: makeListener(id), variables });
  await waiting;
  await persist(id);
  return id;
}

export async function completeUserTask(task, variables, actor) {
  return withLock(task.instance_id, async () => {
    const entry = live.get(task.instance_id);
    const api = entry.execution.getPostponed().find((a) => a.executionId === task.execution_id);
    if (!api) throw Object.assign(new Error('Task is no longer active in the process'), { status: 409 });
    Object.assign(api.environment.variables, variables);
    const merged = { ...instanceVariables(task.instance_id), ...variables };
    db.prepare('UPDATE instances SET variables=? WHERE id=?').run(JSON.stringify(merged), task.instance_id);
    db.prepare(`UPDATE tasks SET status='completed', completed_at=datetime('now'), completed_by=?, data=? WHERE id=?`)
      .run(actor, JSON.stringify(variables), task.id);
    logHistory({ docId: api.environment.variables.docId, instanceId: task.instance_id, actor, action: 'task.completed', elementId: task.element_id, detail: task.name });
    const waiting = settled(entry);
    api.signal({ form: variables, completedBy: actor });
    await waiting;
    await persist(task.instance_id);
  });
}

export async function cancelInstance(instanceId, actor) {
  const entry = live.get(instanceId);
  if (entry) await entry.engine.stop();
  live.delete(instanceId);
  db.prepare(`UPDATE instances SET status='cancelled', ended_at=datetime('now') WHERE id=?`).run(instanceId);
  db.prepare(`UPDATE tasks SET status='cancelled' WHERE instance_id=? AND status='open'`).run(instanceId);
  const inst = db.prepare('SELECT doc_id FROM instances WHERE id=?').get(instanceId);
  if (inst?.doc_id) db.prepare(`UPDATE documents SET status='cancelled', updated_at=datetime('now') WHERE id=? AND status!='archived'`).run(inst.doc_id);
  logHistory({ docId: inst?.doc_id, instanceId, actor, action: 'instance.cancelled' });
}

/** Startup: recover persisted state of all running instances and resume them. */
export async function recoverAll() {
  const rows = db.prepare(`SELECT id, process_id, state FROM instances WHERE status='running' AND state IS NOT NULL`).all();
  let ok = 0;
  for (const row of rows) {
    try {
      const engine = new Engine({ name: row.id, moddleOptions: { camunda }, services: makeServices(row.id) })
        .recover(JSON.parse(row.state));
      const entry = attach(row.id, engine, null);
      entry.execution = await engine.resume({ listener: makeListener(row.id) });
      ok++;
    } catch (err) {
      console.error(`[runtime] could not recover ${row.id}:`, err.message);
      db.prepare(`UPDATE instances SET status='failed', error=? WHERE id=?`).run(`Recovery failed: ${err.message}`, row.id);
    }
  }
  return { recovered: ok, total: rows.length };
}

export function activeElementIds(instanceId) {
  return db.prepare(`SELECT element_id FROM tasks WHERE instance_id=? AND status='open'`).all(instanceId).map((r) => r.element_id);
}

export function instanceVariables(instanceId) {
  const row = db.prepare('SELECT variables FROM instances WHERE id=?').get(instanceId);
  return json(row?.variables);
}
