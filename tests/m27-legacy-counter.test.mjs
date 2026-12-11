// What migration 27 does to legacy `pending` offer rows that look like a seller's counter.
//
// The rule it pins: NOTHING is relabelled. `offers` has never recorded who proposed a row, so a matching
// countered parent and the counter wording are circumstances, not a link. Case A is the one that makes a
// relabel wrong: a buyer whose offer was countered at 1300 and declined, who then offers exactly 1300
// themselves - it matches the parent AND (if they type it) the wording, and it is the buyer's own row.
//
// HAND-BUILT SHAPE (see docs/gaps.md item 7): version 26 is a label here, the table carries only the
// columns this test needs and never went through migrations 1-26. It is evidence about migration 27's
// rule, not about any customer database. Provenance: PRAGMA user_version = 26, offers DDL below.
//
// Bite: put the old UPDATE back (relabel on a countered parent with equal amount) and case A flips to
// counter_pending, and "no pending row changed" goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../server/migrations.js';

const WORDING = 'عرض مضاد من البائع';
function v26() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm27-legacy-'));
  const db = new Database(path.join(dir, 'v26.db'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL,
      price REAL, status TEXT NOT NULL DEFAULT 'active', sold_at TEXT);
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL, amount REAL NOT NULL, amount_minor INTEGER, counter_amount REAL, note TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', created_at TEXT, responded_at TEXT, buyer_confirmed_at TEXT, handover INTEGER DEFAULT 0);
    CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL UNIQUE, offer_id INTEGER,
      seller_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL, price_minor INTEGER,
      price_source TEXT NOT NULL CHECK (price_source IN ('accepted_offer','unrecorded')),
      confirmed_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')));
    CREATE TABLE migration_log (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')), app_version TEXT DEFAULT '', backup_path TEXT DEFAULT '', note TEXT DEFAULT '');
  `);
  db.prepare("INSERT INTO users(id,name,phone,pin) VALUES (1,'seller','01000000001','x'),(2,'b1','01000000002','x'),(3,'b2','01000000003','x')").run();
  db.prepare("INSERT INTO listings(id,user_id,title,price) VALUES (1,1,'a',2000),(2,1,'b',2000),(3,1,'c',2000)").run();
  const o = db.prepare('INSERT INTO offers(id,listing_id,buyer_id,seller_id,amount,counter_amount,note,status) VALUES (?,?,?,?,?,?,?,?)');
  // listing 1: buyer 2 offered 1000, seller countered 1300 (parent countered), then a pending row at 1300
  o.run(1, 1, 2, 1, 1000, 1300, '', 'countered');
  o.run(2, 1, 2, 1, 1300, null, WORDING, 'pending');   // A: wording + parent; could be the old counter OR the buyer typing it
  // listing 2: parent match, plain note
  o.run(3, 2, 2, 1, 900, 1200, '', 'countered');
  o.run(4, 2, 3, 1, 1200, null, '', 'pending');        // B: parent match only
  // listing 3: wording, no parent
  o.run(5, 3, 3, 1, 700, null, WORDING, 'pending');    // C: wording only
  o.run(6, 3, 2, 1, 650, null, '', 'accepted');        // D: not pending, never touched
  db.pragma('user_version = 26');
  return db;
}
const snapshot = (db) => JSON.stringify(db.prepare('SELECT id,status,amount,note,buyer_id,seller_id FROM offers ORDER BY id').all());

test('no pending row changes status, amount or note', () => {
  const db = v26();
  const before = snapshot(db);
  runMigrations(db, { check: false });
  assert.equal(snapshot(db), before);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM offers WHERE status='counter_pending'").get().n, 0);
});

test('the buyer-typed lookalike (case A) stays pending', () => {
  const db = v26();
  runMigrations(db, { check: false });
  assert.equal(db.prepare('SELECT status FROM offers WHERE id=2').get().status, 'pending');
});

test('the migration note counts the uncertain rows by kind, from the table', () => {
  const db = v26();
  runMigrations(db, { check: false });
  const note = db.prepare('SELECT note FROM migration_log WHERE version=27').get().note;
  assert.match(note, /3 pending row\(s\) kept as pending/);
  assert.match(note, /1 match a countered parent and carry the counter wording, 1 match a countered parent only, 1 carry the wording only/);
  assert.match(note, /none was relabelled/);
});

test('structural: the status values the server writes are still accepted by the schema chain', () => {
  const db = v26();
  runMigrations(db, { check: false });
  db.prepare("UPDATE offers SET status='counter_pending' WHERE id=2").run();
  assert.equal(db.prepare('SELECT status FROM offers WHERE id=2').get().status, 'counter_pending');
});
