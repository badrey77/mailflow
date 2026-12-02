import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, json, logHistory } from './db.js';
import { config } from './config.js';

const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.gif': 'image/gif', '.webp': 'image/webp', '.txt': 'text/plain',
};
export const ALLOWED_EXT = Object.keys(MIME);

export function mimeFor(filename) {
  return MIME[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}

export function safeName(s) {
  return String(s || '').normalize('NFKD').replace(/[^\w.\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'document';
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function nextRef() {
  const year = new Date().getFullYear();
  const prefix = `MAIL-${year}-`;
  const row = db.prepare(`SELECT ref FROM documents WHERE ref LIKE ? ORDER BY ref DESC LIMIT 1`).get(`${prefix}%`);
  const n = row ? Number(row.ref.slice(prefix.length)) + 1 : 1;
  return prefix + String(n).padStart(5, '0');
}

/** Absolute path of a stored document (paths in the DB are relative to DATA_DIR). */
export function absPath(rel) {
  const p = path.resolve(config.dataDir, rel);
  if (!p.startsWith(path.resolve(config.dataDir) + path.sep)) throw new Error('Invalid path');
  return p;
}

/** Move a temp/hotfolder file into the inbox and create the document row. */
export function ingestFile({ tempPath, originalName, uploadedBy, note }) {
  const ext = path.extname(originalName).toLowerCase();
  const create = db.transaction(() => {
    const ref = nextRef();
    const rel = path.join('inbox', `${ref}${ext}`);
    moveFile(tempPath, absPath(rel));
    const stat = fs.statSync(absPath(rel));
    const title = path.basename(originalName, ext);
    const info = db.prepare(`INSERT INTO documents (ref, title, filename, mime, size, sha256, path, status, metadata, uploaded_by)
      VALUES (?,?,?,?,?,?,?, 'intake', ?, ?)`)
      .run(ref, title, originalName, mimeFor(originalName), stat.size, sha256File(absPath(rel)), rel,
        JSON.stringify(note ? { intakeNote: note } : {}), uploadedBy);
    return info.lastInsertRowid;
  });
  const id = create();
  logHistory({ docId: id, actor: uploadedBy, action: 'document.ingested', detail: { filename: originalName, note } });
  return getDocument(id);
}

/** Replace the file of a document (rescan). The previous file is kept under inbox/replaced. */
export function replaceFile(docId, { tempPath, originalName, actor }) {
  const doc = getDocument(docId);
  const ext = path.extname(originalName).toLowerCase();
  const stamp = Date.now();
  const oldAbs = absPath(doc.path);
  if (fs.existsSync(oldAbs)) moveFile(oldAbs, absPath(path.join('inbox', 'replaced', `${doc.ref}_${stamp}${path.extname(doc.path)}`)));
  const rel = path.join('inbox', `${doc.ref}${ext}`);
  moveFile(tempPath, absPath(rel));
  const stat = fs.statSync(absPath(rel));
  db.prepare(`UPDATE documents SET filename=?, mime=?, size=?, sha256=?, path=?, updated_at=datetime('now') WHERE id=?`)
    .run(originalName, mimeFor(originalName), stat.size, sha256File(absPath(rel)), rel, docId);
  logHistory({ docId, actor, action: 'document.rescanned', detail: { filename: originalName } });
}

/** Service task: file the document into archive/<year>/<docType>/ */
export function archiveDocument(docId, actor = 'system') {
  const doc = getDocument(docId);
  if (!doc) throw new Error(`Document ${docId} not found`);
  const md = doc.metadata;
  const year = (md.receivedDate || doc.created_at).slice(0, 4);
  const type = safeName(md.docType || 'other').toLowerCase();
  const name = `${doc.ref}_${safeName(md.subject || doc.title)}${path.extname(doc.path)}`;
  const rel = path.join('archive', year, type, name);
  moveFile(absPath(doc.path), absPath(rel));
  db.prepare(`UPDATE documents SET path=?, status='archived', archived_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(rel, docId);
  logHistory({ docId, instanceId: doc.instance_id, actor, action: 'document.archived', detail: { path: rel } });
  return rel;
}

export function updateDocument(docId, { title, metadata, status }) {
  const doc = getDocument(docId);
  const md = { ...doc.metadata, ...(metadata || {}) };
  db.prepare(`UPDATE documents SET title=?, metadata=?, status=?, updated_at=datetime('now') WHERE id=?`)
    .run(title ?? doc.title, JSON.stringify(md), status ?? doc.status, docId);
}

export function getDocument(id) {
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, metadata: json(row.metadata) };
}

function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e; // cross-device (temp dir on another volume)
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}
