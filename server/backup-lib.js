// Snapshot and verify, as a library with no dependency on the app.
//
// This file exists to break one cycle: `server/db.js` takes a snapshot before a pending migration, and
// the command-line tool needs the app's open database, so `db.js` imported `backup.js` and `backup.js`
// imported `db.js`. Neither import is needed for these two functions, so they live here and both sides
// import down into this file instead of across into each other.
//
// Nothing here opens the application database, reads the environment, or parses arguments: a test can
// import it without a data directory, and `server/backup.js` stays the library-and-CLI that
// `docs/backup.md` describes.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function stamp(d = new Date()) {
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
