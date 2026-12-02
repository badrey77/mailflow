import Database from 'better-sqlite3';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

for (const dir of [config.dataDir, config.inboxDir, config.archiveDir, config.hotfolderDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT,
  password_hash TEXT NOT NULL,
  groups TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'intake',
  metadata TEXT NOT NULL DEFAULT '{}',
  instance_id TEXT,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);

CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  process_id TEXT NOT NULL,
  doc_id INTEGER REFERENCES documents(id),
  status TEXT NOT NULL DEFAULT 'running',
  state TEXT,
  variables TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_instances_status ON instances(status);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL REFERENCES instances(id),
  execution_id TEXT NOT NULL UNIQUE,
  element_id TEXT NOT NULL,
  name TEXT NOT NULL,
  form_key TEXT,
  candidate_group TEXT,
  assignee TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  data TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  completed_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER,
  instance_id TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  action TEXT NOT NULL,
  element_id TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_history_doc ON history(doc_id);
CREATE INDEX IF NOT EXISTS idx_history_instance ON history(instance_id);
`);

export function json(value, fallback = {}) {
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function logHistory({ docId = null, instanceId = null, actor = null, action, elementId = null, detail = null }) {
  db.prepare(`INSERT INTO history (doc_id, instance_id, actor, action, element_id, detail) VALUES (?,?,?,?,?,?)`)
    .run(docId, instanceId, actor, action, elementId, detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)));
}

export function userGroups(user) {
  return (user.groups || '').split(',').map((g) => g.trim()).filter(Boolean);
}

function seed() {
  const deptCount = db.prepare('SELECT COUNT(*) c FROM departments').get().c;
  if (deptCount === 0) {
    const ins = db.prepare('INSERT INTO departments (id, name) VALUES (?, ?)');
    for (const [id, name] of [['finance', 'Finance'], ['hr', 'Human Resources'], ['legal', 'Legal'], ['management', 'Management']]) ins.run(id, name);
  }
  const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (userCount === 0) {
    const ins = db.prepare('INSERT INTO users (username, name, password_hash, groups) VALUES (?,?,?,?)');
    ins.run('admin', 'Administrator', bcrypt.hashSync(config.adminPassword, 10), 'admin,clerk,scanner');
    if (config.seedDemoUsers) {
      const pw = bcrypt.hashSync('password', 10);
      ins.run('scan', 'Sam Scanner', pw, 'scanner');
      ins.run('clerk', 'Chris Clerk', pw, 'clerk');
      ins.run('finance', 'Fiona Finance', pw, 'finance');
      ins.run('hr', 'Harry HR', pw, 'hr');
      ins.run('legal', 'Laura Legal', pw, 'legal');
    }
  }
}
seed();
