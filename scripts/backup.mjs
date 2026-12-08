// Souq Mostamal backup. Safe while the server runs (SQLite online backup).
//   npm run backup                 -> data/backups/<timestamp>/ (souq.db + uploads + chat-media + manifest.json)
//   npm run backup -- --keep 30    -> keep the newest 30 backups (default 14)
//   npm run backup -- --out D:\souq-backups   -> write somewhere else (another disk or a synced folder)
// Env: SOUQ_DB (database path). Windows-friendly: only Node, no shell tools.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const dbPath = process.env.SOUQ_DB || path.join(dataDir, 'souq.db');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
const keep = Math.max(1, Number(arg('keep', 14)) || 14);
const outRoot = path.resolve(arg('out', path.join(dataDir, 'backups')));

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function copyDir(src, dst) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true }); let n = 0;
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.isDirectory()) n += copyDir(path.join(src, e.name), path.join(dst, e.name));
    else if (e.isFile()) { fs.copyFileSync(path.join(src, e.name), path.join(dst, e.name)); n++; }
  }
  return n;
}

export async function runBackup() {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const dir = path.join(outRoot, stamp);
  fs.mkdirSync(dir, { recursive: true });
  const src = new Database(dbPath, { readonly: true });
  await src.backup(path.join(dir, 'souq.db'));
  src.close();
  // prove the copy is readable and consistent before calling it a backup
  const chk = new Database(path.join(dir, 'souq.db'), { readonly: true });
  const integrity = chk.pragma('integrity_check', { simple: true });
  const users = chk.prepare('SELECT COUNT(*) c FROM users').get().c;
  const listings = chk.prepare('SELECT COUNT(*) c FROM listings').get().c;
  chk.close();
  for (const ext of ['-wal', '-shm']) fs.rmSync(path.join(dir, 'souq.db' + ext), { force: true });
  if (integrity !== 'ok') { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('backup failed integrity check: ' + integrity); }
  const uploads = copyDir(path.join(dataDir, 'uploads'), path.join(dir, 'uploads'));
  const chat = copyDir(path.join(dataDir, 'chat-media'), path.join(dir, 'chat-media'));
  const manifest = { created: new Date().toISOString(), db_sha256: sha(path.join(dir, 'souq.db')), users, listings, uploads, chat_media: chat, integrity };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  // retention: only folders that look like our timestamps are ever deleted
  const all = fs.readdirSync(outRoot).filter(n => /^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d$/.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(outRoot, old), { recursive: true, force: true });
  return { dir, ...manifest };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBackup().then(r => console.log('Backup OK:', r.dir, `(${r.users} users, ${r.listings} listings, ${r.uploads} images)`)).catch(e => { console.error('Backup FAILED:', e.message); process.exit(1); });
}
