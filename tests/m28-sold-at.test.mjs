// Migration 28 (`sold-at-that-was-never-added`): listings.sold_at is in the first-release CREATE TABLE
// and in no earlier migration, so a database whose listings table predates it never gets the column.
//
// HAND-BUILT SHAPE (docs/gaps.md item 7): the database below is labelled user_version 27 and carries only
// the columns this test needs. It did not go through migrations 1-27, so it is evidence about migration 28's
// rule, not about any customer database. Provenance: `PRAGMA user_version` = 27, `listings` DDL in
// shape(). The measured whole-server version of this (a real version-20 database with the column dropped:
// before 28 the server dies with "table listings has no column named sold_at", with 28 it answers
// /api/meta 200 at user_version 28) was run by hand and is not reproduced here.
//
// Bite: make migration 28's `up` return early without the ALTER and cases 1, 2 and 4 go red.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations, MIGRATIONS, LATEST_VERSION } from '../server/migrations.js';

function shape({ withSoldAt }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm28-sold-at-'));
  const db = new Database(path.join(dir, 'v27.db'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL,
      price REAL, status TEXT NOT NULL DEFAULT 'active'${withSoldAt ? ', sold_at TEXT' : ''});
    CREATE TABLE migration_log (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')), app_version TEXT DEFAULT '', backup_path TEXT DEFAULT '', note TEXT DEFAULT '');
  `);
  db.prepare("INSERT INTO users(id,name,phone,pin) VALUES (1,'seller','01000000001','x')").run();
  if (withSoldAt) {
    db.prepare("INSERT INTO listings(id,user_id,title,price,status,sold_at) VALUES (1,1,'old sold',100,'sold','2026-11-01 10:00:00'),(2,1,'old sold no date',200,'sold',NULL),(3,1,'live',300,'active',NULL)").run();
  } else {
    db.prepare("INSERT INTO listings(id,user_id,title,price,status) VALUES (1,1,'old sold',100,'sold'),(2,1,'live',300,'active')").run();
  }
  db.pragma('user_version = 27');
  return db;
}
const cols = (db) => db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name);
const note = (db) => db.prepare('SELECT note FROM migration_log WHERE version=28').get()?.note;

test('1: an absent sale-date column is added, and the database ends at the build version', () => {
  const db = shape({ withSoldAt: false });
  assert.ok(!cols(db).includes('sold_at'), 'precondition: the shape really lacks the column');
  runMigrations(db, { check: false });
  assert.ok(cols(db).includes('sold_at'));
  assert.equal(db.pragma('user_version', { simple: true }), LATEST_VERSION);
  assert.equal(db.prepare('SELECT name FROM migration_log WHERE version=28').get().name, 'sold-at-that-was-never-added');
});

test('2: an old sold row gets NULL, nothing else about any row changes, and the note counts it from the table', () => {
  const db = shape({ withSoldAt: false });
  const before = JSON.stringify(db.prepare('SELECT id,user_id,title,price,status FROM listings ORDER BY id').all());
  runMigrations(db, { check: false });
  assert.equal(JSON.stringify(db.prepare('SELECT id,user_id,title,price,status FROM listings ORDER BY id').all()), before);
  assert.deepEqual(db.prepare('SELECT id, sold_at FROM listings ORDER BY id').all(), [{ id: 1, sold_at: null }, { id: 2, sold_at: null }]);
  assert.match(note(db), /1 sold listing\(s\) now carry an unknown sale date/);
});

test('3: an existing date is left exactly as it was, and the migration says it did nothing', () => {
  const db = shape({ withSoldAt: true });
  runMigrations(db, { check: false });
  assert.deepEqual(db.prepare('SELECT id, sold_at FROM listings ORDER BY id').all(),
    [{ id: 1, sold_at: '2026-11-01 10:00:00' }, { id: 2, sold_at: null }, { id: 3, sold_at: null }]);
  assert.match(note(db), /already present: nothing to do/);
});

test('4: structural, migration 28 is registered with this name and is the one that adds the column', () => {
  const m = MIGRATIONS.find((x) => x.version === 28);
  assert.ok(m, 'migration 28 must exist');
  assert.equal(m.name, 'sold-at-that-was-never-added');
  assert.match(String(m.up), /ALTER TABLE listings ADD COLUMN sold_at/);
});
