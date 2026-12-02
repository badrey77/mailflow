/**
 * Scanner hot folder: network scanners drop files into HOTFOLDER_DIR (e.g. via an SMB/FTP share
 * mounted into the container). Every file that has stopped growing is ingested and starts a process.
 * Sub-folders are used as the uploader name, e.g. hotfolder/frontdesk/scan001.pdf -> "frontdesk".
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { ALLOWED_EXT } from './storage.js';

const seen = new Map(); // file -> { size, mtimeMs }

export function startHotfolder(ingestAndStart) {
  if (config.hotfolderPollMs <= 0) return;
  const failed = path.join(config.hotfolderDir, '_failed');
  let busy = false;

  const scan = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const file of walk(config.hotfolderDir)) {
        const st = fs.statSync(file);
        const prev = seen.get(file);
        seen.set(file, { size: st.size, mtimeMs: st.mtimeMs });
        // only pick up files whose size didn't change since the last poll (scanner finished writing)
        if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs || st.size === 0) continue;
        seen.delete(file);
        const rel = path.relative(config.hotfolderDir, file);
        const sub = rel.includes(path.sep) ? rel.split(path.sep)[0] : 'scanner';
        if (!ALLOWED_EXT.includes(path.extname(file).toLowerCase())) {
          moveAside(file, failed);
          console.warn(`[hotfolder] unsupported file moved to _failed: ${rel}`);
          continue;
        }
        try {
          const doc = await ingestAndStart({ tempPath: file, originalName: path.basename(file), uploadedBy: `hotfolder:${sub}` });
          console.log(`[hotfolder] ingested ${rel} as ${doc.ref}`);
        } catch (err) {
          console.error(`[hotfolder] failed ${rel}: ${err.message}`);
          if (fs.existsSync(file)) moveAside(file, failed);
        }
      }
    } finally {
      busy = false;
    }
  };
  setInterval(scan, config.hotfolderPollMs).unref();
  console.log(`[hotfolder] watching ${config.hotfolderDir} every ${config.hotfolderPollMs} ms`);
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

function moveAside(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(file, path.join(dir, `${Date.now()}_${path.basename(file)}`));
}
