import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { db, json, logHistory } from './db.js';
import { login, logout, requireAuth, requireGroup, hasGroup, publicUser } from './auth.js';
import { ingestFile, replaceFile, getDocument, updateDocument, absPath, ALLOWED_EXT } from './storage.js';
import { loadForm, validateForm } from './forms.js';
import * as runtime from './runtime.js';
import { startHotfolder } from './hotfolder.js';

const MAIN_PROCESS = process.env.MAIN_PROCESS || 'mail_intake';
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const tmpDir = path.join(config.dataDir, 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });
const upload = multer({
  dest: tmpDir,
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // multer decodes names as latin1; restore UTF-8
    file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ok = ALLOWED_EXT.includes(path.extname(file.originalname).toLowerCase());
    cb(ok ? null : Object.assign(new Error(`File type not allowed: ${file.originalname}`), { status: 400 }), ok);
  },
});

const httpError = (status, message) => Object.assign(new Error(message), { status });

// ---------- visibility rules ----------
const seesAll = (user) => hasGroup(user, ...config.seeAllRoles);

function docVisibilitySql(user, alias = 'd') {
  if (seesAll(user)) return { sql: '1=1', params: [] };
  const groups = user.groups.length ? user.groups : ['__none__'];
  return {
    sql: `(json_extract(${alias}.metadata,'$.department') IN (${groups.map(() => '?').join(',')})
           OR ${alias}.uploaded_by = ?
           OR ${alias}.instance_id IN (SELECT instance_id FROM tasks WHERE assignee = ? OR completed_by = ?))`,
    params: [...groups, user.username, user.username, user.username],
  };
}

function canSeeDoc(user, docId) {
  const v = docVisibilitySql(user);
  return !!db.prepare(`SELECT 1 FROM documents d WHERE d.id = ? AND ${v.sql}`).get(docId, ...v.params);
}

function canWorkOn(user, task) {
  return hasGroup(user, 'admin') || task.assignee === user.username || (!task.assignee && user.groups.includes(task.candidate_group));
}

function currentSteps(instanceId) {
  return db.prepare(`SELECT id, name, element_id, assignee, candidate_group FROM tasks WHERE instance_id = ? AND status='open'`).all(instanceId);
}

function docSummary(d) {
  const md = json(d.metadata);
  return {
    id: d.id, ref: d.ref, title: d.title, filename: d.filename, mime: d.mime, size: d.size, status: d.status,
    docType: md.docType, sender: md.sender, subject: md.subject, department: md.department, receivedDate: md.receivedDate,
    tags: md.tags, uploadedBy: d.uploaded_by, createdAt: d.created_at, archivedAt: d.archived_at, instanceId: d.instance_id,
    steps: d.instance_id ? currentSteps(d.instance_id).map((t) => t.name) : [],
  };
}

function taskRow(t) {
  return {
    id: t.id, name: t.name, elementId: t.element_id, formKey: t.form_key, group: t.candidate_group, assignee: t.assignee,
    status: t.status, createdAt: t.created_at, completedAt: t.completed_at, completedBy: t.completed_by, instanceId: t.instance_id,
    doc: t.doc_id ? { id: t.doc_id, ref: t.ref, title: t.title, sender: json(t.metadata).sender, priority: json(t.metadata).priority } : null,
  };
}

// ---------- public ----------
app.get('/api/health', (req, res) => res.json({ ok: true, processes: runtime.listDefinitions().length }));
app.post('/api/login', login);
app.post('/api/logout', logout);

app.use('/api', requireAuth);

// ---------- session / users ----------
app.get('/api/me', (req, res) => res.json(req.user));
app.post('/api/me/password', (req, res) => {
  const { current, next } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!bcrypt.compareSync(String(current || ''), u.password_hash)) throw httpError(400, 'Current password is wrong');
  if (String(next || '').length < 6) throw httpError(400, 'New password must be at least 6 characters');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(next, 10), u.id);
  res.json({ ok: true });
});

app.get('/api/users', requireGroup('admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY username').all().map(publicUser));
});
app.post('/api/users', requireGroup('admin'), (req, res) => {
  const { username, name, email, password, groups = [] } = req.body || {};
  const uname = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(uname)) throw httpError(400, 'Username: 2–40 chars, a-z 0-9 . _ -');
  if (!name) throw httpError(400, 'Name is required');
  if (String(password || '').length < 6) throw httpError(400, 'Password must be at least 6 characters');
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(uname)) throw httpError(409, 'Username already exists');
  const info = db.prepare('INSERT INTO users (username, name, email, password_hash, groups) VALUES (?,?,?,?,?)')
    .run(uname, name, email || null, bcrypt.hashSync(password, 10), groups.join(','));
  res.status(201).json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid)));
});
app.patch('/api/users/:id', requireGroup('admin'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) throw httpError(404, 'User not found');
  const { name, email, groups, active, password } = req.body || {};
  if (u.id === req.user.id && (active === false || (groups && !groups.includes('admin')))) throw httpError(400, 'You cannot lock yourself out');
  if (password && String(password).length < 6) throw httpError(400, 'Password must be at least 6 characters');
  db.prepare('UPDATE users SET name=?, email=?, groups=?, active=?, password_hash=? WHERE id=?').run(
    name ?? u.name, email ?? u.email, groups ? groups.join(',') : u.groups, active === undefined ? u.active : (active ? 1 : 0),
    password ? bcrypt.hashSync(password, 10) : u.password_hash, u.id);
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(u.id)));
});

app.get('/api/groups', (req, res) => {
  res.json({ roles: config.roles, departments: db.prepare('SELECT * FROM departments ORDER BY name').all() });
});
app.post('/api/departments', requireGroup('admin'), (req, res) => {
  const id = String(req.body?.id || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim();
  if (!/^[a-z0-9_-]{2,30}$/.test(id) || !name) throw httpError(400, 'Department needs an id (a-z, 0-9) and a name');
  if (config.roles.includes(id)) throw httpError(400, 'That id is reserved for a role');
  db.prepare('INSERT INTO departments (id, name) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(id, name);
  res.status(201).json({ id, name });
});
app.delete('/api/departments/:id', requireGroup('admin'), (req, res) => {
  db.prepare('DELETE FROM departments WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// ---------- dashboard ----------
app.get('/api/stats', (req, res) => {
  const g = req.user.groups.length ? req.user.groups : ['__none__'];
  const ph = g.map(() => '?').join(',');
  const v = docVisibilitySql(req.user);
  res.json({
    myTasks: db.prepare(`SELECT COUNT(*) c FROM tasks WHERE status='open' AND assignee=?`).get(req.user.username).c,
    groupTasks: db.prepare(`SELECT COUNT(*) c FROM tasks WHERE status='open' AND assignee IS NULL AND candidate_group IN (${ph})`).get(...g).c,
    inProgress: db.prepare(`SELECT COUNT(*) c FROM documents d WHERE status IN ('intake','in_progress') AND ${v.sql}`).get(...v.params).c,
    archivedThisMonth: db.prepare(`SELECT COUNT(*) c FROM documents d WHERE status='archived' AND archived_at >= date('now','start of month') AND ${v.sql}`).get(...v.params).c,
    archivedTotal: db.prepare(`SELECT COUNT(*) c FROM documents d WHERE status='archived' AND ${v.sql}`).get(...v.params).c,
  });
});

// ---------- intake ----------
app.post('/api/documents', requireGroup('scanner', 'admin'), upload.array('files', 50), async (req, res) => {
  if (!req.files?.length) throw httpError(400, 'No files uploaded');
  const out = [];
  for (const f of req.files) {
    out.push(await ingestAndStart({ tempPath: f.path, originalName: f.originalname, uploadedBy: req.user.username, note: req.body.note }));
  }
  res.status(201).json(out);
});

export async function ingestAndStart({ tempPath, originalName, uploadedBy, note }) {
  const doc = ingestFile({ tempPath, originalName, uploadedBy, note });
  const instanceId = await runtime.startInstance(MAIN_PROCESS, { docId: doc.id, docRef: doc.ref, filename: doc.filename, uploadedBy }, uploadedBy);
  db.prepare('UPDATE documents SET instance_id=? WHERE id=?').run(instanceId, doc.id);
  return docSummary(db.prepare('SELECT * FROM documents WHERE id=?').get(doc.id));
}

// ---------- documents & storage ----------
app.get('/api/documents', (req, res) => {
  const { q, status, docType, department, year, uploadedBy } = req.query;
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;
  const v = docVisibilitySql(req.user);
  const where = [v.sql];
  const params = [...v.params];
  if (q) {
    where.push(`(d.ref LIKE ? OR d.title LIKE ? OR d.filename LIKE ? OR d.metadata LIKE ?)`);
    params.push(...Array(4).fill(`%${q}%`));
  }
  if (status === 'active') where.push(`d.status IN ('intake','in_progress')`);
  else if (status) { where.push('d.status = ?'); params.push(status); }
  if (docType) { where.push(`json_extract(d.metadata,'$.docType') = ?`); params.push(docType); }
  if (department) { where.push(`json_extract(d.metadata,'$.department') = ?`); params.push(department); }
  if (year) { where.push(`substr(coalesce(json_extract(d.metadata,'$.receivedDate'), d.created_at),1,4) = ?`); params.push(String(year)); }
  if (uploadedBy) { where.push('d.uploaded_by = ?'); params.push(uploadedBy); }
  const w = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM documents d WHERE ${w}`).get(...params).c;
  const rows = db.prepare(`SELECT d.* FROM documents d WHERE ${w} ORDER BY d.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ total, items: rows.map(docSummary) });
});

app.get('/api/storage/tree', (req, res) => {
  const v = docVisibilitySql(req.user);
  const rows = db.prepare(`SELECT substr(coalesce(json_extract(d.metadata,'$.receivedDate'), d.created_at),1,4) AS year,
      coalesce(json_extract(d.metadata,'$.docType'),'other') AS docType, COUNT(*) AS count
    FROM documents d WHERE d.status='archived' AND ${v.sql} GROUP BY year, docType ORDER BY year DESC, docType`).all(...v.params);
  const tree = {};
  for (const r of rows) (tree[r.year] ||= { year: r.year, count: 0, types: [] }), tree[r.year].count += r.count, tree[r.year].types.push({ docType: r.docType, count: r.count });
  res.json(Object.values(tree).sort((a, b) => b.year.localeCompare(a.year)));
});

app.get('/api/documents/:id', (req, res) => {
  if (!canSeeDoc(req.user, req.params.id)) throw httpError(404, 'Document not found');
  const doc = getDocument(req.params.id);
  const history = db.prepare(`SELECT h.*, u.name AS actor_name FROM history h LEFT JOIN users u ON u.username = h.actor
    WHERE h.doc_id = ? AND h.action != 'element.completed' ORDER BY h.id`).all(doc.id)
    .map((h) => ({ ...h, detail: json(h.detail, h.detail) }));
  const tasks = doc.instance_id ? db.prepare(`SELECT * FROM tasks WHERE instance_id=? ORDER BY id`).all(doc.instance_id).map(taskRow) : [];
  const instance = doc.instance_id ? db.prepare('SELECT id, process_id, status, started_at, ended_at, error FROM instances WHERE id=?').get(doc.instance_id) : null;
  res.json({ ...docSummary(db.prepare('SELECT * FROM documents WHERE id=?').get(doc.id)), metadata: doc.metadata, sha256: doc.sha256, path: doc.path, history, tasks, instance });
});

app.patch('/api/documents/:id', requireGroup('admin', 'clerk'), (req, res) => {
  const doc = getDocument(req.params.id);
  if (!doc) throw httpError(404, 'Document not found');
  const allowed = ['docType', 'sender', 'subject', 'receivedDate', 'reference', 'tags', 'department', 'retentionYears'];
  const md = Object.fromEntries(Object.entries(req.body?.metadata || {}).filter(([k]) => allowed.includes(k)));
  updateDocument(doc.id, { title: req.body?.title, metadata: md });
  logHistory({ docId: doc.id, actor: req.user.username, action: 'document.updated', detail: md });
  res.json({ ok: true });
});

app.get('/api/documents/:id/file', (req, res) => {
  if (!canSeeDoc(req.user, req.params.id)) throw httpError(404, 'Document not found');
  const doc = getDocument(req.params.id);
  const file = absPath(doc.path);
  if (!fs.existsSync(file)) throw httpError(410, 'File missing in storage');
  const name = `${doc.ref}${path.extname(doc.path)}`;
  res.setHeader('Content-Type', doc.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  fs.createReadStream(file).pipe(res);
});

// ---------- tasks ----------
app.get('/api/tasks', (req, res) => {
  const scope = req.query.scope || 'mine';
  const status = req.query.status === 'completed' ? 'completed' : 'open';
  const base = `SELECT t.*, d.id AS doc_id, d.ref, d.title, d.metadata FROM tasks t JOIN instances i ON i.id=t.instance_id
    LEFT JOIN documents d ON d.id=i.doc_id WHERE t.status = ?`;
  const g = req.user.groups.length ? req.user.groups : ['__none__'];
  let rows;
  if (scope === 'mine') rows = db.prepare(`${base} AND ${status === 'open' ? 't.assignee' : 't.completed_by'} = ? ORDER BY t.id DESC LIMIT 200`).all(status, req.user.username);
  else if (scope === 'group') rows = db.prepare(`${base} AND t.assignee IS NULL AND t.candidate_group IN (${g.map(() => '?').join(',')}) ORDER BY t.id`).all(status, ...g);
  else if (scope === 'all' && hasGroup(req.user, 'admin')) rows = db.prepare(`${base} ORDER BY t.id DESC LIMIT 500`).all(status);
  else throw httpError(400, 'Unknown scope');
  res.json(rows.map(taskRow));
});

function loadTask(id) {
  const t = db.prepare(`SELECT t.*, d.id AS doc_id, d.ref, d.title, d.metadata FROM tasks t JOIN instances i ON i.id=t.instance_id
    LEFT JOIN documents d ON d.id=i.doc_id WHERE t.id=?`).get(id);
  if (!t) throw httpError(404, 'Task not found');
  return t;
}

app.get('/api/tasks/:id', (req, res) => {
  const t = loadTask(req.params.id);
  if (!canWorkOn(req.user, t) && !(t.doc_id && canSeeDoc(req.user, t.doc_id))) throw httpError(404, 'Task not found');
  const form = loadForm(t.form_key);
  const variables = runtime.instanceVariables(t.instance_id);
  const shown = (form?.showVariables || []).map((s) => ({ ...s, value: variables[s.name] })).filter((s) => s.value);
  // prefill: completed tasks show what was submitted; open tasks get the document's current index data
  // (e.g. when a document comes back to the clerk). Decisions (routing, reasons) always start empty.
  const docMeta = json(t.metadata);
  const prefill = {};
  for (const f of form?.fields || []) {
    if (f.comment || f.type === 'file') continue;
    if (t.status !== 'completed' && !f.document) continue;
    const v = t.status === 'completed' ? json(t.data)[f.name] : docMeta[f.name];
    if (v !== undefined) prefill[f.name] = v;
  }
  res.json({ ...taskRow(t), form, shown, prefill, canWork: t.status === 'open' && canWorkOn(req.user, t) });
});

app.post('/api/tasks/:id/claim', (req, res) => {
  const t = loadTask(req.params.id);
  if (t.status !== 'open') throw httpError(409, 'Task is already closed');
  if (t.assignee && t.assignee !== req.user.username) throw httpError(409, `Already claimed by ${t.assignee}`);
  if (!canWorkOn(req.user, t)) throw httpError(403, 'This task is not for your group');
  db.prepare('UPDATE tasks SET assignee=? WHERE id=?').run(req.user.username, t.id);
  logHistory({ docId: t.doc_id, instanceId: t.instance_id, actor: req.user.username, action: 'task.claimed', elementId: t.element_id, detail: t.name });
  res.json({ ok: true });
});

app.post('/api/tasks/:id/unclaim', (req, res) => {
  const t = loadTask(req.params.id);
  if (t.assignee !== req.user.username && !hasGroup(req.user, 'admin')) throw httpError(403, 'Not your task');
  db.prepare('UPDATE tasks SET assignee=NULL WHERE id=?').run(t.id);
  logHistory({ docId: t.doc_id, instanceId: t.instance_id, actor: req.user.username, action: 'task.released', elementId: t.element_id, detail: t.name });
  res.json({ ok: true });
});

app.post('/api/tasks/:id/assign', requireGroup('admin'), (req, res) => {
  const t = loadTask(req.params.id);
  const to = req.body?.username || null;
  if (to && !db.prepare('SELECT 1 FROM users WHERE username=? AND active=1').get(to)) throw httpError(400, 'Unknown user');
  db.prepare('UPDATE tasks SET assignee=? WHERE id=?').run(to, t.id);
  logHistory({ docId: t.doc_id, instanceId: t.instance_id, actor: req.user.username, action: 'task.assigned', elementId: t.element_id, detail: { to } });
  res.json({ ok: true });
});

app.post('/api/tasks/:id/complete', upload.single('file'), async (req, res) => {
  const t = loadTask(req.params.id);
  const cleanup = () => req.file && fs.existsSync(req.file.path) && fs.unlinkSync(req.file.path);
  try {
    if (t.status !== 'open') throw httpError(409, 'Task is already closed');
    if (!canWorkOn(req.user, t)) throw httpError(403, 'This task is not for you');
    const form = loadForm(t.form_key);
    if (!form) throw httpError(500, `Form "${t.form_key}" not found`);
    const values = req.is('multipart/form-data') ? req.body : (req.body || {});
    const { errors, variables, documentFields, comment, notes, fileField } = validateForm(form, values, { hasFile: !!req.file });
    if (Object.keys(errors).length) return res.status(422).json({ error: 'Please check the form', fields: errors });

    if (!t.assignee) db.prepare('UPDATE tasks SET assignee=? WHERE id=?').run(req.user.username, t.id);
    if (req.file && fileField) {
      replaceFile(t.doc_id, { tempPath: req.file.path, originalName: req.file.originalname, actor: req.user.username });
    }
    if (t.doc_id) {
      const doc = getDocument(t.doc_id);
      updateDocument(t.doc_id, {
        title: documentFields.subject || doc.title,
        metadata: documentFields,
        status: doc.status === 'intake' ? 'in_progress' : doc.status,
      });
    }
    for (const n of notes) logHistory({ docId: t.doc_id, instanceId: t.instance_id, actor: req.user.username, action: 'comment', elementId: t.element_id, detail: n });
    if (comment) logHistory({ docId: t.doc_id, instanceId: t.instance_id, actor: req.user.username, action: 'comment', elementId: t.element_id, detail: comment });
    await runtime.completeUserTask(t, variables, req.user.username);
    const next = db.prepare(`SELECT id FROM tasks WHERE instance_id=? AND status='open' AND (assignee=? OR candidate_group IN (${req.user.groups.map(() => '?').join(',') || "''"})) LIMIT 1`)
      .get(t.instance_id, req.user.username, ...req.user.groups);
    res.json({ ok: true, nextTaskId: next?.id || null });
  } finally {
    cleanup();
  }
});

// ---------- processes / monitoring ----------
app.get('/api/processes', requireGroup('admin', 'clerk'), (req, res) => {
  res.json(runtime.listDefinitions().map((d) => ({
    ...d,
    counts: Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM instances WHERE process_id=? GROUP BY status').all(d.id).map((r) => [r.status, r.c])),
  })));
});
app.get('/api/processes/:id/xml', (req, res) => {
  const def = runtime.getDefinition(req.params.id);
  if (!def) throw httpError(404, 'Process not found');
  res.type('application/xml').send(def.source);
});

app.get('/api/instances', requireGroup('admin', 'clerk'), (req, res) => {
  const status = req.query.status || 'running';
  const rows = db.prepare(`SELECT i.id, i.process_id, i.status, i.started_by, i.started_at, i.ended_at, i.error, d.id AS doc_id, d.ref, d.title
    FROM instances i LEFT JOIN documents d ON d.id = i.doc_id ${status === 'all' ? '' : 'WHERE i.status = ?'} ORDER BY i.started_at DESC LIMIT 300`)
    .all(...(status === 'all' ? [] : [status]));
  res.json(rows.map((r) => ({ ...r, steps: currentSteps(r.id) })));
});

app.get('/api/instances/:id', requireGroup('admin', 'clerk'), (req, res) => {
  const i = db.prepare(`SELECT i.id, i.process_id, i.status, i.started_by, i.started_at, i.ended_at, i.error, i.variables, d.id AS doc_id, d.ref, d.title
    FROM instances i LEFT JOIN documents d ON d.id = i.doc_id WHERE i.id=?`).get(req.params.id);
  if (!i) throw httpError(404, 'Instance not found');
  const events = db.prepare(`SELECT element_id, COUNT(*) c FROM history WHERE instance_id=? AND action='element.completed' GROUP BY element_id`).all(i.id);
  res.json({
    ...i,
    variables: json(i.variables),
    active: runtime.activeElementIds(i.id),
    completed: Object.fromEntries(events.map((e) => [e.element_id, e.c])),
    tasks: db.prepare(`SELECT * FROM tasks WHERE instance_id=? ORDER BY id`).all(i.id).map(taskRow),
    history: db.prepare(`SELECT * FROM history WHERE instance_id=? ORDER BY id`).all(i.id).map((h) => ({ ...h, detail: json(h.detail, h.detail) })),
  });
});

app.post('/api/instances/:id/cancel', requireGroup('admin'), async (req, res) => {
  await runtime.cancelInstance(req.params.id, req.user.username);
  res.json({ ok: true });
});

// ---------- static UI ----------
app.use('/vendor/bpmn-js', express.static(path.join(config.root, 'node_modules', 'bpmn-js', 'dist')));
app.use(express.static(config.publicDir));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(config.publicDir, 'index.html')));

// ---------- errors ----------
app.use((err, req, res, next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `File too large (max ${config.maxUploadMb} MB)` : err.message });
});

// ---------- boot ----------
if (config.jwtSecret === 'change-me-in-production') console.warn('[security] JWT_SECRET is not set — set it in .env before going live');
const defs = runtime.loadDefinitions();
console.log(`[runtime] loaded ${defs.length} process definition(s): ${defs.map((d) => d.id).join(', ')}`);
const rec = await runtime.recoverAll();
console.log(`[runtime] recovered ${rec.recovered}/${rec.total} running instance(s)`);
startHotfolder(ingestAndStart);
app.listen(config.port, () => console.log(`[http] MailFlow listening on :${config.port}`));
