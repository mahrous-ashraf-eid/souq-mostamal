// The whole upgrade chain, from a version-24 database to the build version, for sale prices and the
// frozen money list. Synthetic rows only.
//
// The fixture mirrors the real legacy schema: `offers.amount` is declared REAL (initial commit
// server/db.js; the v1.0.10 fixture says `amount REAL NOT NULL`), so SQLite stores a well-formed number
// written as text as a number, and only a value that is NOT a well-formed number stays TEXT.
//
// What it pins:
//   - a confirmed handover whose offer amount is not a well-formed number ('abc', '', '0abc') ends as an
//     UNRECORDED sale (price NULL), never as a priced zero. Migration 25 wrote these as 0 / 'accepted_offer'
//     and 26 left them; 29 corrects them.
//   - a genuine numeric zero stays 0 / 'accepted_offer', a known amount (300.5 -> 30050) is unchanged, and
//     '0.00' (stored as a number through REAL affinity) stays a valid zero.
//   - a sale whose offer does not belong to it, or names no offer, is left alone and counted unresolved.
//   - 29 writes only price_minor and price_source: no date, buyer, seller or offer reference changes.
//   - migration 26 rounds with its own frozen list; adding an entry to the live MONEY_COLUMNS changes nothing.
//   - the note on 26 says the upgrade time is not a verified sale date, and no stored date is rewritten.
//
// HAND-BUILT SHAPE (docs/gaps.md item 7): labelled user_version 24, never went through migrations 1-24.
// Evidence about the chain 25-29, not about any customer database.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations, LATEST_VERSION, MIGRATIONS } from '../server/migrations.js';
import { MONEY_COLUMNS } from '../server/money.js';

// amount REAL, exactly as the supported legacy schemas declare it.
function v24({ extraListing = false, textAmount = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sale-chain-'));
  const db = new Database(path.join(dir, 'v24.db'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL,
      price REAL, status TEXT NOT NULL DEFAULT 'active', sold_at TEXT);
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL, amount ${textAmount ? '' : 'REAL NOT NULL'}, amount_minor INTEGER, counter_amount REAL, note TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', created_at TEXT, responded_at TEXT, buyer_confirmed_at TEXT, handover INTEGER DEFAULT 0);
    CREATE TABLE migration_log (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')), app_version TEXT DEFAULT '', backup_path TEXT DEFAULT '', note TEXT DEFAULT '');
  `);
  db.prepare("INSERT INTO users(id,name,phone,pin) VALUES (1,'seller','01000000001','x'),(2,'buyer','01000000002','x')").run();
  const l = db.prepare("INSERT INTO listings(id,user_id,title,price,status,sold_at) VALUES (?,1,?,100,'sold',?)");
  for (let i = 1; i <= 6; i++) l.run(i, 'l' + i, '2026-11-01 10:00:00');
  if (extraListing) l.run(7, 'l7', null);           // sold, no handover, no sold_at: the 26 date fallback
  const o = db.prepare("INSERT INTO offers(id,listing_id,buyer_id,seller_id,amount,amount_minor,status,buyer_confirmed_at,handover) VALUES (?,?,2,1,?,NULL,'accepted','2026-11-02 09:00:00',1)");
  o.run(1, 1, 'abc'); o.run(2, 2, 0); o.run(3, 3, 300.5); o.run(4, 4, '0.00'); o.run(5, 5, '0abc'); o.run(6, 6, '');
  db.pragma('user_version = 24');
  return db;
}
const controls = (db) => db.prepare(`SELECT o.listing_id AS listing, typeof(o.amount) AS t, o.amount AS amount,
  (SELECT s.price_minor FROM sales s WHERE s.listing_id = o.listing_id) AS price_minor,
  (SELECT s.price_source FROM sales s WHERE s.listing_id = o.listing_id) AS price_source
  FROM offers o ORDER BY o.id`).all();
const sale = (db) => Object.fromEntries(db.prepare('SELECT listing_id, price_minor, price_source FROM sales ORDER BY listing_id').all()
  .map((r) => [r.listing_id, [r.price_minor, r.price_source]]));
const note = (db, v) => db.prepare('SELECT note FROM migration_log WHERE version=?').get(v)?.note;

test('1: controls - each stored type, value and resulting sale price, across the whole chain', () => {
  const db = v24();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'sales'").get().n, 0, 'no sale rows before the chain');
  runMigrations(db, { check: false });
  const rows = controls(db);
  for (const r of rows) console.log(`  control listing ${r.listing}: stored ${r.t} ${JSON.stringify(r.amount)} -> sale ${JSON.stringify(r.price_minor)} / ${r.price_source}`);
  assert.equal(db.pragma('user_version', { simple: true }), LATEST_VERSION);
  const s = sale(db);
  assert.deepEqual(s[1], [null, 'unrecorded'], "'abc' must not be a priced zero");
  assert.deepEqual(s[6], [null, 'unrecorded'], "'' must not be a priced zero");
  assert.deepEqual(s[5], [null, 'unrecorded'], "'0abc' must not be blessed as a zero");
});

test('2: a genuine zero and valid prices are preserved exactly', () => {
  const db = v24();
  runMigrations(db, { check: false });
  const s = sale(db);
  assert.deepEqual(s[2], [0, 'accepted_offer']);       // the number 0
  assert.deepEqual(s[3], [30050, 'accepted_offer']);   // 300.5
  assert.deepEqual(s[4], [0, 'accepted_offer']);       // '0.00', stored as a number by REAL affinity
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sales').get().n, 6, 'no sale row added or lost');
});

test('3: provenance - an offer of another listing, or no offer, is left alone and named by id', () => {
  const db = v24();
  runMigrations(db, { check: false });
  // listing 1: repoint its sale at an offer of a different listing, price back to the old zero shape
  db.prepare("INSERT INTO offers(id,listing_id,buyer_id,seller_id,amount,status,buyer_confirmed_at,handover) VALUES (99,3,2,1,'abc','accepted','2026-11-02 09:00:00',1)").run();
  db.prepare("UPDATE sales SET offer_id = 99, price_minor = 0, price_source = 'accepted_offer' WHERE listing_id = 1").run();
  // listing 2: a priced zero that names no offer at all
  db.prepare("UPDATE sales SET offer_id = NULL WHERE listing_id = 2").run();
  const before = db.prepare('SELECT * FROM sales WHERE listing_id IN (1,2) ORDER BY listing_id').all();
  const n = MIGRATIONS.find((m) => m.version === 29).up(db);
  assert.deepEqual(db.prepare('SELECT * FROM sales WHERE listing_id IN (1,2) ORDER BY listing_id').all(), before,
    'neither row may be changed: the correction is scoped to an offer that belongs to the sale');
  assert.match(n, /unresolved, left alone: 2/);
  assert.match(n, /no-offer: 1 \(sale id\(s\) \d+\)/, 'a sale with no named offer is its own reason');
  assert.match(n, /offer-other-listing: 1 \(sale id\(s\) \d+\)/, 'an offer of another listing is its own reason');
});

test('3b: a mismatched party or an unconfirmed offer is unresolved, not corrected', () => {
  const db = v24();
  runMigrations(db, { check: false });
  // listing 3: the offer names a different seller than the sale row
  db.prepare('UPDATE offers SET seller_id = 2, buyer_id = 1 WHERE id = 3').run();
  // listing 4: the offer carries no buyer confirmation
  db.prepare('UPDATE offers SET buyer_confirmed_at = NULL WHERE id = 4').run();
  db.prepare("UPDATE sales SET price_minor = 0, price_source = 'accepted_offer' WHERE listing_id IN (3,4)").run();
  const n = MIGRATIONS.find((m) => m.version === 29).up(db);
  assert.deepEqual(sale(db)[3], [0, 'accepted_offer'], 'a party mismatch is not corrected');
  assert.deepEqual(sale(db)[4], [0, 'accepted_offer'], 'an unconfirmed offer is not corrected');
  assert.match(n, /party-mismatch: 1/);
  assert.match(n, /offer-unconfirmed: 1/);
});

test('3c: the self-sale shape migration 26 produces (sale buyer NULL, offer buyer = seller) is corrected', () => {
  const db = v24();
  runMigrations(db, { check: false });
  db.prepare('UPDATE offers SET buyer_id = seller_id WHERE id = 1').run();
  db.prepare("UPDATE sales SET buyer_id = NULL, price_minor = 0, price_source = 'accepted_offer' WHERE listing_id = 1").run();
  const n = MIGRATIONS.find((m) => m.version === 29).up(db);
  assert.deepEqual(sale(db)[1], [null, 'unrecorded'], 'the allowed shape is still corrected');
  assert.match(n, /^1 sale\(s\) priced 0/);
});

test('4: 29 writes only price_minor and price_source - no date, buyer, seller or offer reference', () => {
  const db = v24();
  runMigrations(db, { check: false });
  db.prepare("UPDATE sales SET price_minor = 0, price_source = 'accepted_offer' WHERE listing_id IN (1,5)").run();
  const cols = 'listing_id, offer_id, seller_id, buyer_id, confirmed_at, created_at';
  const before = db.prepare(`SELECT ${cols} FROM sales ORDER BY listing_id`).all();
  const n = MIGRATIONS.find((m) => m.version === 29).up(db);
  assert.deepEqual(db.prepare(`SELECT ${cols} FROM sales ORDER BY listing_id`).all(), before, 'no other column may move');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sales').get().n, before.length);
  assert.match(n, /^2 sale\(s\) priced 0 from an offer whose amount is not a well-formed number reset to unrecorded/);
});

test('5: structural - one classifier decides, and it carries the provenance checks', () => {
  const m = MIGRATIONS.find((x) => x.version === 29);
  assert.ok(m, 'migration 29 must exist');
  const src = String(m.up);
  assert.match(src, /SET price_minor = NULL, price_source = 'unrecorded'/);
  assert.match(src, /r\.offer_listing !== r\.sale_listing/, 'listing linkage must be checked');
  assert.match(src, /r\.sale_seller !== r\.offer_seller/, 'party match must be checked');
  assert.match(src, /r\.offer_confirmed/, 'confirmation evidence must be checked');
  assert.match(src, /const leftInvalid = read\(\)\.filter\(\(r\) => classify\(r\) === 'invalid'\)/,
    'the post-check must use the same classifier as the write, not a second expression');
});

test('5b: a plain-decimal text zero in a shape without numeric affinity is kept and does not abort', () => {
  // amount declared with no type, so '0.00' stays TEXT (no affinity conversion)
  const db = v24({ textAmount: true });
  assert.equal(db.prepare("SELECT typeof(amount) t FROM offers WHERE id = 4").get().t, 'text', 'the shape really stores text');
  runMigrations(db, { check: false });                 // must not throw
  assert.deepEqual(sale(db)[4], [0, 'accepted_offer'], 'a valid text zero stays a zero');
  assert.match(note(db, 29), /1 plain-decimal text zero\(s\)/);
});

test('8: a skipped write is caught by the per-id postcondition, not only by a re-read', () => {
  const db = v24();
  runMigrations(db, { check: false });
  // put one row back into the old shape, then make the correction's UPDATE silently do nothing
  db.prepare("UPDATE sales SET price_minor = 0, price_source = 'accepted_offer' WHERE listing_id = 1").run();
  db.exec("CREATE TRIGGER no_sale_update BEFORE UPDATE ON sales BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(() => MIGRATIONS.find((m) => m.version === 29).up(db),
    /sale id 1 was classified invalid but the correction changed 0 row\(s\)/);
  assert.deepEqual(sale(db)[1], [0, 'accepted_offer'], 'the row really is still wrong: the failure is real');
});

test('6: migration 26 rounds with its own frozen money list, not the live one', () => {
  const live = { table: 'wanted_posts', column: 'title_extra' };
  const db = v24();
  db.exec('CREATE TABLE wanted_posts (id INTEGER PRIMARY KEY, max_budget REAL, title_extra REAL)');
  db.prepare('INSERT INTO wanted_posts(id, max_budget, title_extra) VALUES (1, 10.004, 10.004)').run();
  MONEY_COLUMNS.push(live);
  try {
    runMigrations(db, { check: false });
  } finally {
    MONEY_COLUMNS.pop();
  }
  const r = db.prepare('SELECT max_budget, title_extra FROM wanted_posts').get();
  assert.equal(r.max_budget, 10, 'the frozen list still rounds max_budget');
  assert.equal(r.title_extra, 10.004, 'a column added to the live list later is not touched by 26');
});

test('7: the note on 26 says upgrade time is not a verified sale date, and stored dates are untouched', () => {
  const db = v24({ extraListing: true });
  runMigrations(db, { check: false });
  assert.match(note(db, 26), /1 carry the time of this upgrade as their date \(NOT a verified sale date/);
  assert.equal(db.prepare('SELECT sold_at FROM listings WHERE id = 7').get().sold_at, null, 'listings.sold_at stays NULL');
  assert.equal(db.prepare("SELECT confirmed_at FROM sales WHERE listing_id = 1").get().confirmed_at, '2026-11-02 09:00:00');
});
