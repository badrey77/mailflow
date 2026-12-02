import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || path.join(root, 'data');

export const config = {
  root,
  port: Number(process.env.PORT || 8080),
  dataDir,
  dbFile: path.join(dataDir, 'mailflow.sqlite'),
  inboxDir: path.join(dataDir, 'inbox'),
  archiveDir: path.join(dataDir, 'archive'),
  hotfolderDir: process.env.HOTFOLDER_DIR || path.join(dataDir, 'hotfolder'),
  hotfolderPollMs: Number(process.env.HOTFOLDER_POLL_MS || 10000),
  processesDir: process.env.PROCESSES_DIR || path.join(root, 'processes'),
  formsDir: process.env.FORMS_DIR || path.join(root, 'forms'),
  publicDir: path.join(root, 'public'),
  jwtSecret: process.env.JWT_SECRET || 'change-me-in-production',
  sessionHours: Number(process.env.SESSION_HOURS || 12),
  adminPassword: process.env.ADMIN_PASSWORD || 'admin',
  seedDemoUsers: (process.env.SEED_DEMO_USERS ?? 'true') === 'true',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 50),
  // Roles are fixed; departments are managed in the admin screen.
  roles: ['admin', 'scanner', 'clerk'],
  // Roles that see every document, not only their department's.
  seeAllRoles: ['admin', 'clerk', 'scanner'],
};
