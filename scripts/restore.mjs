// Restore a backup made by backup.mjs.  STOP THE SERVER FIRST.
//   npm run restore -- data/backups/2026-11-30-10-00-00
// The current database and images are kept in data/before-restore-<time>/ so a wrong restore can be undone.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const dbPath = process.env.SOUQ_DB || path.join(dataDir, 'souq.db');
const from = process.argv[2];
if (!from) { console.error('Usage: npm run restore -- <backup folder>'); process.exit(1); }
const dir = path.resolve(from);
const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'souq.db'))).digest('hex');
if (h !== man.db_sha256) { console.error('Backup is damaged (checksum mismatch). Nothing was changed.'); process.exit(1); }
const chk = new Database(path.join(dir, 'souq.db'), { readonly: true });
if (chk.pragma('integrity_check', { simple: true }) !== 'ok') { console.error('Backup database failed its integrity check. Nothing was changed.'); process.exit(1); }
chk.close();
const safe = path.join(dataDir, 'before-restore-' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19));
fs.mkdirSync(safe, { recursive: true });
for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(dbPath + ext)) fs.renameSync(dbPath + ext, path.join(safe, path.basename(dbPath) + ext));
for (const d of ['uploads', 'chat-media']) if (fs.existsSync(path.join(dataDir, d))) fs.renameSync(path.join(dataDir, d), path.join(safe, d));
fs.copyFileSync(path.join(dir, 'souq.db'), dbPath);
for (const d of ['uploads', 'chat-media']) if (fs.existsSync(path.join(dir, d))) fs.cpSync(path.join(dir, d), path.join(dataDir, d), { recursive: true }); else fs.mkdirSync(path.join(dataDir, d), { recursive: true });
console.log('Restored from', dir, `(${man.users} users, ${man.listings} listings). Previous data saved in ${safe}`);
