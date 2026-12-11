// Off-box backup and restore verification.
//
// A copy of the database that sits on the same disk as the database is not a backup: the disk that
// fails takes both. This writes a consistent snapshot to a directory you point at another machine or
// another volume, prunes old snapshots, and can verify a snapshot by opening it and reading it.
//
// Usage (cron, once a day):
//   node server/backup.js --out /mnt/backups/souq --keep-days 30
//   node server/backup.js --verify /mnt/backups/souq/souq-2026-12-09-0300.db
//
// The two functions live in `./backup-lib.js`, which imports nothing from the app: this file is the
// library's public face and its command line. The one import of `./db.js` happens below, inside the
// command-line branch, because opening the application database is a thing only a command needs.
import { pathToFileURL } from 'node:url';
import { backupTo, verifyBackup } from './backup-lib.js';

export { backupTo, verifyBackup };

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
