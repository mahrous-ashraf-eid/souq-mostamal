// The search index is checked as stored state, not as a screen behaviour.
//
// Three different things can go wrong with a filter index over `listings`, and they need three
// different counters because none of them is visible from the search results:
//   orphaned       a row in the index whose listing is gone — nothing reads it, but it grows forever;
//   missing_active an active listing with no row — the silent loss: it exists and cannot be found;
//   stale          a row whose text is not what the triggers would write now — the dropped update
//                  trigger: the old words keep matching and the new words never will.
//
// Migration 16 counts all three and rebuilds when any is non-zero. Every counter here is proven to
// bite by breaking the thing it watches and watching the number move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations, currentVersion, LATEST_VERSION, normalizeSearchText } from '../server/migrations.js';

// The application database, built the way the app builds it: db.js creates the schema and then runs the
// migrations. `runMigrations` alone does not create tables, it upgrades a database that already has them.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-fts-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?fts=${Date.now()}`);
// A copy of the migrated database per test, taken synchronously. Tests that drop a trigger or move a
// version must not be able to affect each other, and a shared database made the order matter.
const template = appDb.serialize();
let seq = 0;

function fresh() {
  const file = path.join(dir, `t${seq++}.db`);
  fs.writeFileSync(file, template);
  const db = new Database(file);
  db.prepare("INSERT OR IGNORE INTO users (id,name,phone,pin) VALUES (1,'بائع','01000000001','x')").run();
  db.prepare("INSERT OR IGNORE INTO categories (id,slug,name_ar,icon) VALUES (1,'phones','موبايلات','📱')").run();
  return db;
}

// The search migration is 21, and this file is about the search migration. It used to read
// LATEST_VERSION, which was the same number until migration 22 (dropping the duration-bound money
// columns) came after it: then these tests started reading migration 22's note and reporting it as the
// search migration's verdict. A test that measures a decision has to name the version that carries it.
const SEARCH_VERSION = 21;
const note16 = (db) => db.prepare('SELECT note FROM migration_log WHERE version=?').get(SEARCH_VERSION).note;

function counters(db) {
  const orphaned = db.prepare('SELECT COUNT(*) n FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid WHERE l.id IS NULL').get().n;
  const missingActive = db.prepare("SELECT COUNT(*) n FROM listings l WHERE l.status='active' AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)").get().n;
  // Rebuilt from the rows themselves, so it measures the text rather than trusting either writer.
  const stale = db.prepare('SELECT l.id, l.title, l.description, f.title AS ft, f.description AS fd FROM listings l JOIN listings_fts f ON f.rowid = l.id').all()
    .filter((r) => r.ft !== normalizeSearchText(r.title) || r.fd !== normalizeSearchText(r.description || '')).length;
  return { orphaned, missingActive, stale };
}

const add = (db, title, description = '') => db.prepare("INSERT INTO listings (user_id,title,description,price,category_id,status) VALUES (1,?,?,1000,1,'active')").run(title, description).lastInsertRowid;
// The real search path normalizes the query before MATCH (server/index.js: normAr + asciiDigits), so
// this does the same: a test that passed the raw word would be measuring a path nobody uses.
const rawMatches = (db, q) => db.prepare('SELECT f.rowid id FROM listings_fts f WHERE listings_fts MATCH ? ORDER BY f.rowid').all(q).map((r) => r.id);
const matches = (db, q) => rawMatches(db, normalizeSearchText(q));
// Re-running the newest migration is how the heal path is tested: step the version back one and run.
const rerun16 = (db) => { db.pragma(`user_version = ${SEARCH_VERSION - 1}`); return runMigrations(db, { check: false }); };

test('a fresh database comes out of the newest migration with all three counters at zero, and says so', () => {
  const db = fresh();
  assert.equal(currentVersion(db), LATEST_VERSION);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
  // missing_any replaced missing_active in the "verified" line when the counter stopped filtering by
  // status: a sold listing with no index row is missing from the index exactly like an active one.
  assert.match(note16(db), /search index verified: orphaned=0 missing_any=0 stale=0/);
});

test('insert, update and delete keep the index in step with the listing', () => {
  const db = fresh();
  const id = add(db, 'آيفون ١٢ برو', 'بحالة ممتازة');
  assert.deepEqual(matches(db, 'ايفون'), [id], 'the index holds the normalized text, so the normalized word finds it');
  assert.deepEqual(rawMatches(db, 'آيفون'), [], 'the raw form is not in the index: the query has to be normalized before MATCH');
  assert.deepEqual(matches(db, 'آيفون'), [id]);

  db.prepare("UPDATE listings SET title='سامسونج جالاكسي' WHERE id=?").run(id);
  assert.deepEqual(matches(db, 'ايفون'), [], 'the old title still matches after an update');
  assert.deepEqual(matches(db, 'سامسونج'), [id], 'the new title does not match after an update');

  db.prepare('DELETE FROM listings WHERE id=?').run(id);
  assert.deepEqual(matches(db, 'سامسونج'), []);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
});

test('a soft-deleted listing keeps its index row, and the status condition is what keeps it out of results', () => {
  const db = fresh();
  const id = add(db, 'دراجة هوائية للبيع');
  db.prepare("UPDATE listings SET status='deleted', deleted_at=datetime('now') WHERE id=?").run(id);

  // Deliberate: the triggers do not touch the index on a status change. Removing the row would mean a
  // re-published listing has to be re-inserted, and a listing that exists but cannot be found is worse
  // than a row nobody reads.
  assert.deepEqual(matches(db, 'دراجة'), [id], 'the index row is expected to stay');
  const activeOnly = db.prepare("SELECT COUNT(*) n FROM listings l WHERE l.status='active' AND l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?)").get(normalizeSearchText('دراجة')).n;
  assert.equal(activeOnly, 0, 'a soft-deleted listing came back from a status-filtered search');
  // The bite: widen the condition the way a future edit could, and the same row does come back. That is
  // what makes the assertion above meaningful rather than true by accident.
  const widened = db.prepare("SELECT COUNT(*) n FROM listings l WHERE l.status IN ('active','deleted') AND l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?)").get(normalizeSearchText('دراجة')).n;
  assert.equal(widened, 1);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
});

test('a missing insert trigger shows up as missing_active, and re-running 16 heals it', () => {
  const db = fresh();
  add(db, 'تلفزيون 32 بوصة');
  db.exec('DROP TRIGGER listings_fts_ai');
  const id = add(db, 'غسالة أوتوماتيك');
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 1, stale: 0 });

  rerun16(db);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
  assert.match(note16(db), /orphaned=0 missing_any=1 missing_active=1 stale=0/);
  assert.deepEqual(matches(db, 'غسالة'), [id], 'the healed row is findable');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='trigger' AND name='listings_fts_ai'").get().n, 1);
});

test('a missing delete trigger shows up as orphaned, and re-running 16 heals it', () => {
  const db = fresh();
  const id = add(db, 'مكتب خشب');
  db.exec('DROP TRIGGER listings_fts_ad');
  db.prepare('DELETE FROM listings WHERE id=?').run(id);
  assert.deepEqual(counters(db), { orphaned: 1, missingActive: 0, stale: 0 });

  rerun16(db);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
  assert.match(note16(db), /orphaned=1/);
});

test('a missing update trigger shows up as stale, and re-running 16 heals it', () => {
  const db = fresh();
  const id = add(db, 'بدلة رجالي مقاس 50');
  db.exec('DROP TRIGGER listings_fts_au');
  db.prepare("UPDATE listings SET title='جزمة رياضية' WHERE id=?").run(id);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 1 });
  assert.deepEqual(matches(db, 'بدلة'), [id], 'the stale text is still matching the old word, which is the failure');

  rerun16(db);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
  assert.deepEqual(matches(db, 'بدلة'), [], 'after the rebuild the old word is gone');
  assert.deepEqual(matches(db, 'جزمة'), [id]);
});

test('a healthy database is not rebuilt: the second run reports the check, not a rebuild', () => {
  const db = fresh();
  add(db, 'شقة للإيجار في أكتوبر');
  rerun16(db);
  // missing_any replaced missing_active in the "verified" line when the counter stopped filtering by
  // status: a sold listing with no index row is missing from the index exactly like an active one.
  assert.match(note16(db), /search index verified: orphaned=0 missing_any=0 stale=0/);
  assert.doesNotMatch(note16(db), /rebuilt/);
});

test('Arabic spellings that sellers type reach the index through the normalized form', () => {
  const db = fresh();
  const cases = [
    ['أيفون ١٥ برو ماكس', ['ايفون', 'ايفون 15']],
    ['سيارة تويوتا مستعملة', ['سياره']],
    ['مصطفى للموبايلات', ['مصطفي']],
    ['شقة في أكتوبر', ['اكتوبر']],
    ['سعر ١٥٠٠ جنيه', ['1500']],
  ];
  const ids = {};
  for (const [title] of cases) ids[title] = add(db, title);
  for (const [title, queries] of cases) {
    for (const q of queries) {
      assert.ok(matches(db, normalizeSearchText(q)).includes(ids[title]), `"${q}" did not find "${title}"`);
    }
  }
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
});
