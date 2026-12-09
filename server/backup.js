// Off-box backup and restore verification.
//
// A copy of the database that sits on the same disk as the database is not a backup: the disk that
// fails takes both. This writes a consistent snapshot to a directory you point at another machine or
// another volume, prunes old snapshots, and can verify a snapshot by opening it and reading it.
//
// Usage (cron, once a day):
//   node server/backup.js --out /mnt/backups/souq --keep-days 30
//   node server/backup.js --verify /mnt/backups/souq/souq-2026-12-09-0300.db
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

// better-sqlite3's backup() is the safe way to copy a live database: it reads through the WAL and
// restarts if the source changes mid-copy, so the file is never a half-written mixture.
export async function backupTo(db, outDir, { keepDays = 30, now = new Date() } = {}) {
  if (!outDir) throw new Error('backup target directory is required');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `souq-${stamp(now)}.db`);
  await db.backup(file);
  const { size } = fs.statSync(file);

  const cutoff = now.getTime() - keepDays * 24 * 60 * 60 * 1000;
  const pruned = [];
  for (const name of fs.readdirSync(outDir)) {
    if (!/^souq-.*\.db$/.test(name)) continue;
    const full = path.join(outDir, name);
    if (fs.statSync(full).mtimeMs < cutoff) {
      fs.unlinkSync(full);
      pruned.push(name);
    }
  }
  return { file, bytes: size, pruned };
}

// Prove a snapshot is readable and complete, not just that a file exists.
export function verifyBackup(file) {
  const db = new Database(file, { readonly: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    const tables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n;
    const counts = {};
    for (const t of ['users', 'listings', 'offers', 'messages']) {
      try { counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch { counts[t] = null; }
    }
    const version = db.pragma('user_version', { simple: true });
    return { ok: integrity === 'ok' && tables > 0, integrity, tables, counts, userVersion: version };
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = (name, fallback = null) => {
    const i = process.argv.indexOf(`--${name}`);
    return i === -1 ? fallback : process.argv[i + 1];
  };
  if (arg('verify')) {
    process.stdout.write(`${JSON.stringify(verifyBackup(arg('verify')), null, 2)}\n`);
  } else {
    const { default: db } = await import('./db.js');
    const result = await backupTo(db, arg('out'), { keepDays: Number(arg('keep-days', 30)) });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
}
