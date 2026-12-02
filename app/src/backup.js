// Online backup of the database: `docker compose exec app node src/backup.js`
// Writes /data/backups/mailflow-YYYYMMDD-HHMMSS.sqlite. Back up /data/archive together with it.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';

const dir = path.join(config.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const target = path.join(dir, `mailflow-${stamp}.sqlite`);
const db = new Database(config.dbFile, { readonly: true });
await db.backup(target);
db.close();
console.log(`Backup written to ${target}`);
