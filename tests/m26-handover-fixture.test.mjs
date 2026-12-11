// What migration 26 does to sale rows on a database that HAS an offers table.
//
// This is a REGRESSION fixture, not a test of the offers guard. It builds the version-25 shapes by hand, so
// it can only exercise the migration on a database where `offers` exists - which means it passes with the
// guard and without it, by design. The guard itself is exercised by tests/retention.test.mjs, a database
// with no offers table at all, which is red without the guard (`no such table: offers`, five cases).
// Do not read a green here as evidence that the guard works.
//
// What it does pin, and why it is worth a floor: migration 25 wrote one sale row per listing with
// INSERT OR IGNORE, so the row it kept was whichever confirmed handover it reached first. In this fixture
// that is the seller's OWN offer - offer 1, buyer 1, 10000 piastres, 12-01 - while the latest confirmed
// handover is offer 5, buyer 3, 30050 piastres, 12-03. That is a sale recording the wrong buyer and the
// wrong money, silently, and the seller's revenue would have shown a figure that belonged to someone else.
// Migration 26 moves it. Change either number by accident and this file goes red.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations, LATEST_VERSION } from '../server/migrations.js';

function v25() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm26-handover-'));
  const p = path.join(dir, 'v25.db');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL,
      price REAL, status TEXT NOT NULL DEFAULT 'active', sold_at TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL, amount REAL NOT NULL, amount_minor INTEGER, status TEXT NOT NULL DEFAULT 'pending',
      buyer_confirmed_at TEXT, handover INTEGER DEFAULT 0);
    CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL UNIQUE, offer_id INTEGER,
      seller_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL, price_minor INTEGER,
      price_source TEXT NOT NULL CHECK (price_source IN ('accepted_offer','unrecorded')),
      confirmed_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')));
    CREATE TABLE migration_log (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')), app_version TEXT DEFAULT '', backup_path TEXT DEFAULT '',
      note TEXT DEFAULT '');
  `);
  db.prepare("INSERT INTO users(id,name,phone,pin) VALUES (1,'seller','01000000001','x'),(2,'b1','01000000002','x'),(3,'b2','01000000003','x'),(4,'b3','01000000004','x')").run();
  db.prepare("INSERT INTO listings(id,user_id,title,price,status,sold_at) VALUES (1,1,'fridge',5000,'sold','2026-12-03 11:00:00'),(2,1,'stove',2200,'sold','2026-12-05 11:00:00'),(3,1,'desk',1500,'active',NULL)").run();
  const off = db.prepare("INSERT INTO offers(id,listing_id,buyer_id,seller_id,amount,amount_minor,status,buyer_confirmed_at,handover) VALUES (?,?,?,?,?,?,'accepted',?,1)");
  off.run(1, 1, 1, 1, 100, 10000, '2026-12-01 10:00:00');      // the seller's own offer, earliest
  off.run(2, 1, 2, 1, 250.75, 25075, '2026-12-02 10:00:00');
  off.run(5, 1, 3, 1, 300.5, 30050, '2026-12-03 10:00:00');     // the latest confirmed handover
  off.run(6, 2, 2, 1, 400, 40000, '2026-12-04 10:00:00');
  off.run(7, 2, 3, 1, 500, 50000, '2026-12-05 10:00:00');
  const sale = db.prepare("INSERT INTO sales(listing_id,offer_id,seller_id,buyer_id,price_minor,price_source,confirmed_at) VALUES (?,?,?,?,?,'accepted_offer',?)");
  sale.run(1, 1, 1, 1, 10000, '2026-12-01 10:00:00');          // what migration 25's INSERT OR IGNORE kept
  sale.run(2, 7, 1, 3, 50000, '2026-12-05 10:00:00');          // already the latest: must not count as changed
  db.pragma('user_version = 25');
  return { db, dir };
}
const rows = (db) => db.prepare('SELECT listing_id,offer_id,buyer_id,price_minor,confirmed_at FROM sales ORDER BY listing_id').all();

test('the sale is moved from the first handover it kept to the latest confirmed one', () => {
  const { db, dir } = v25();
  try {
    const before = rows(db);
    assert.deepEqual(before[0], { listing_id: 1, offer_id: 1, buyer_id: 1, price_minor: 10000, confirmed_at: '2026-12-01 10:00:00' });
    runMigrations(db, { check: false, log: () => {} });
    const after = rows(db);
    // the numbers that were wrong: buyer 1 and 100.00 EGP, the seller's own offer, from 12-01
    assert.deepEqual(after[0], { listing_id: 1, offer_id: 5, buyer_id: 3, price_minor: 30050, confirmed_at: '2026-12-03 10:00:00' });
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a row that already holds the latest handover is left alone and is not counted as reconciled', () => {
  const { db, dir } = v25();
  try {
    runMigrations(db, { check: false, log: () => {} });
    const after = rows(db);
    assert.deepEqual(after[1], { listing_id: 2, offer_id: 7, buyer_id: 3, price_minor: 50000, confirmed_at: '2026-12-05 10:00:00' });
    const note = (db.prepare('SELECT note FROM migration_log WHERE version=26').get() || {}).note || '';
    assert.match(note, /1 existing sale row\(s\) reconciled to the latest of 2 listing\(s\)/);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a listing with no confirmed handover still gets no sale row', () => {
  const { db, dir } = v25();
  try {
    runMigrations(db, { check: false, log: () => {} });
    assert.equal(db.prepare('SELECT COUNT(*) n FROM sales WHERE listing_id=3').get().n, 0);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// Not a hardcoded 26: the point is that this old shape comes out at the version this build knows, and a
// literal here turns every later migration into a red test that says nothing about migration 26. The
// number is still printed on failure, so a wrong end version is visible rather than inferred.
test('the database ends at the version this build knows', () => {
  const { db, dir } = v25();
  try {
    runMigrations(db, { check: false, log: () => {} });
    assert.equal(db.pragma('user_version', { simple: true }), LATEST_VERSION, `ended at ${db.pragma('user_version', { simple: true })}, expected ${LATEST_VERSION}`);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
