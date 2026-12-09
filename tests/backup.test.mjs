// The backup is only worth having if it can be restored: write a snapshot, open it as a database,
// check the rows are there, and check the pruning keeps the window it promises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { backupTo, verifyBackup } from '../server/backup.js';

function seededDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-backup-'));
  const db = new Database(path.join(dir, 'souq.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, price REAL NOT NULL);
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER, amount REAL);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT);
    INSERT INTO users (name, phone) VALUES ('أحمد','01000000001'), ('منى','01000000002');
    INSERT INTO listings (user_id,title,price) VALUES (1,'تليفون',3000),(2,'لابتوب',12000);
    INSERT INTO offers (listing_id,amount) VALUES (1,2800);
    INSERT INTO messages (body) VALUES ('تمام');
  `);
  return { db, dir };
}

test('a backup of a live database can be opened and holds the same rows', async () => {
  const { db, dir } = seededDb();
  const out = path.join(dir, 'offsite');
  const result = await backupTo(db, out);
  assert.ok(fs.existsSync(result.file));
  assert.ok(result.bytes > 0);
  assert.deepEqual(result.pruned, []);

  const check = verifyBackup(result.file);
  assert.equal(check.ok, true, check.integrity);
  assert.equal(check.integrity, 'ok');
  assert.equal(check.counts.users, 2);
  assert.equal(check.counts.listings, 2);
  assert.equal(check.counts.offers, 1);
  assert.equal(check.counts.messages, 1);
  const restored = new Database(result.file, { readonly: true });
  assert.equal(restored.prepare('SELECT title FROM listings WHERE id=2').get().title, 'لابتوب');
  restored.close();
});

test('snapshots older than the window are pruned and newer ones are kept', async () => {
  const { db, dir } = seededDb();
  const out = path.join(dir, 'offsite');
  fs.mkdirSync(out, { recursive: true });
  const old = path.join(out, 'souq-2026-01-01-0300.db');
  fs.writeFileSync(old, 'old snapshot');
  const ancient = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  fs.utimesSync(old, ancient, ancient);
  const keep = path.join(out, 'souq-2026-12-01-0300.db');
  fs.writeFileSync(keep, 'recent snapshot');

  const result = await backupTo(db, out, { keepDays: 30 });
  assert.deepEqual(result.pruned, ['souq-2026-01-01-0300.db']);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(keep), true);
  assert.equal(fs.existsSync(result.file), true);
});

test('verifyBackup says no when the file is not a database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-bad-'));
  const bad = path.join(dir, 'souq-broken.db');
  fs.writeFileSync(bad, 'not a database at all');
  assert.throws(() => verifyBackup(bad));
});

test('backupTo refuses to run without a target directory', async () => {
  const { db } = seededDb();
  await assert.rejects(() => backupTo(db, ''));
});
