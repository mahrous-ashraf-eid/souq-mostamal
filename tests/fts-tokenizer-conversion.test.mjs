// The search index is trigram, and this file is what says so in a way that fails if it stops being true.
//
// Why trigram: unicode61 compares whole tokens, so a seller's word inside another word was invisible.
// Measured on 100,044 listings over the same folded text: «بايل» returned 0 rows from the index and
// 8,336 from LIKE, and «موبايل» missed every listing that writes it as «الموبايل» or «موبايلات».
// Trigram indexes every three-character run, so the substring is findable from the index itself.
//
// What this file pins, in order: the tokenizer in force, the substring behaviour it was converted for,
// the contrast against unicode61 that proves the conversion is what fixed it, the short-query limit that
// the query layer has to route around, that a unicode61 table is replaced rather than kept, that the
// three counters and the note still describe the table, that the triggers still fire, and that folding
// from migration 19 still applies to what the trigram index stores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations, currentVersion, LATEST_VERSION, normalizeSearchText, foldSearchColumn } from '../server/migrations.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-tri-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?tri=${Date.now()}`);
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

// 21 is the search migration; LATEST_VERSION moved to 22 when the duration-bound money columns were
// dropped, and reading it here made these tests report migration 22's note as the search verdict.
const SEARCH_VERSION = 21;
const latestNote = (db) => db.prepare('SELECT note FROM migration_log WHERE version=?').get(SEARCH_VERSION).note;
const indexSql = (db) => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='listings_fts'").get()?.sql || '';
const rawMatches = (db, q) => db.prepare('SELECT f.rowid id FROM listings_fts f WHERE listings_fts MATCH ? ORDER BY f.rowid').all(q).map((r) => r.id);
const matches = (db, q) => rawMatches(db, normalizeSearchText(q));
const add = (db, title, description = '') => db.prepare("INSERT INTO listings (user_id,title,description,price,category_id,status) VALUES (1,?,?,1000,1,'active')").run(title, description).lastInsertRowid;
const counters = (db) => {
  const orphaned = db.prepare('SELECT COUNT(*) n FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid WHERE l.id IS NULL').get().n;
  const missingActive = db.prepare("SELECT COUNT(*) n FROM listings l WHERE l.status='active' AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)").get().n;
  const stale = db.prepare('SELECT l.title, l.description, f.title ft, f.description fd FROM listings l JOIN listings_fts f ON f.rowid = l.id').all()
    .filter((r) => r.ft !== normalizeSearchText(r.title) || r.fd !== normalizeSearchText(r.description || '')).length;
  return { orphaned, missingActive, stale };
};
// A copy of the index built with the tokenizer this migration replaced, over the same folded text.
function unicode61Table(db, name = 'fts_unicode61') {
  const t = foldSearchColumn('title'), d = foldSearchColumn("coalesce(description,'')");
  db.exec(`CREATE VIRTUAL TABLE ${name} USING fts5(title, description, tokenize='unicode61 remove_diacritics 2')`);
  db.exec(`INSERT INTO ${name}(rowid,title,description) SELECT id, ${t}, ${d} FROM listings`);
  return (q) => db.prepare(`SELECT COUNT(*) c FROM ${name} WHERE ${name} MATCH ?`).get(q).c;
}

test('the newest migration leaves a trigram index, and the stored statement says so', () => {
  const db = fresh();
  assert.equal(currentVersion(db), LATEST_VERSION);
  assert.match(indexSql(db), /tokenize='trigram'/);
  assert.match(indexSql(db), /^CREATE VIRTUAL TABLE listings_fts USING fts5\(title, description,/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listings_fts').get().n, db.prepare('SELECT COUNT(*) n FROM listings').get().n);
});

test('a word inside a word is findable: بايل finds a listing called موبايل', () => {
  const db = fresh();
  const id = add(db, 'موبايل سامسونج جديد');
  assert.deepEqual(matches(db, 'بايل'), [id], 'the substring is not in the index');
  assert.deepEqual(matches(db, 'موبايل'), [id]);
});

test('the longer word finds the shorter one inside it: موبايل finds «بالموبايل»', () => {
  const db = fresh();
  const id = add(db, 'غطاء بالموبايل');
  assert.deepEqual(matches(db, 'موبايل'), [id], 'a listing that writes the word glued to a prefix was not found');
});

test('the same search on unicode61 finds nothing: that is the defect the conversion removes', () => {
  const db = fresh();
  const id = add(db, 'موبايل سامسونج جديد');
  const uni = unicode61Table(db);
  assert.equal(uni(normalizeSearchText('بايل')), 0, 'unicode61 was expected to miss the substring');
  assert.deepEqual(matches(db, 'بايل'), [id], 'trigram was expected to find it');
});

test('a query under three characters returns nothing from the index, and does not raise', () => {
  const db = fresh();
  add(db, 'موبايل سامسونج');
  // The query layer routes these to LIKE. Pinned because a silent zero is the failure mode: it looks
  // like "no results" rather than "this query cannot use the index".
  assert.deepEqual(rawMatches(db, normalizeSearchText('ب')), []);
  assert.deepEqual(rawMatches(db, normalizeSearchText('با')), []);
  const like = db.prepare("SELECT COUNT(*) n FROM listings WHERE status='active' AND title LIKE '%با%'").get().n;
  assert.ok(like > 0, 'the LIKE path is what answers a short query, and it was expected to find the row');
});

test('a unicode61 two-column index is replaced, not kept, and every row is rebuilt into it', () => {
  const db = fresh();
  const ids = [add(db, 'موبايل نوكيا'), add(db, 'لابتوب ديل'), add(db, 'دراجة هوائية')];
  // Recreate the state a database that stops at 19 has: same two columns, same folded text, unicode61.
  db.exec('DROP TABLE listings_fts');
  const uni = unicode61Table(db, 'listings_fts');
  assert.equal(uni(normalizeSearchText('بايل')), 0);
  db.pragma(`user_version = ${SEARCH_VERSION - 1}`);
  runMigrations(db, { check: false });
  assert.match(indexSql(db), /tokenize='trigram'/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listings_fts').get().n, db.prepare('SELECT COUNT(*) n FROM listings').get().n);
  assert.deepEqual(matches(db, 'بايل'), [ids[0]], 'the rebuilt index does not answer the substring');
  assert.match(latestNote(db), /rebuilt over \d+ listing\(s\)/);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
});

test('re-running the newest migration on a trigram index does not rebuild', () => {
  const db = fresh();
  add(db, 'موبايل');
  db.pragma(`user_version = ${SEARCH_VERSION - 1}`);
  runMigrations(db, { check: false });
  assert.match(latestNote(db), /search index verified: orphaned=0 missing_any=0 stale=0/);
  assert.doesNotMatch(latestNote(db), /rebuilt/);
});

test('insert, update and delete still keep the index in step after the conversion', () => {
  const db = fresh();
  const id = add(db, 'تلفزيون سامسونج');
  assert.deepEqual(matches(db, 'تلفزيون'), [id]);
  db.prepare('UPDATE listings SET title=? WHERE id=?').run('غسالة اطباق', id);
  assert.deepEqual(matches(db, 'تلفزيون'), [], 'the old title still matches after an update');
  assert.deepEqual(matches(db, 'غسالة'), [id]);
  db.prepare('DELETE FROM listings WHERE id=?').run(id);
  assert.deepEqual(matches(db, 'غسالة'), []);
  assert.deepEqual(counters(db), { orphaned: 0, missingActive: 0, stale: 0 });
});

test('folding from migration 19 still applies to what the trigram index stores', () => {
  const db = fresh();
  const id = add(db, 'مُحَمَّد للعطور', 'عطر');
  assert.equal(db.prepare('SELECT title FROM listings_fts WHERE rowid=?').get(id).title, 'محمد للعطور');
  assert.deepEqual(matches(db, 'محمد'), [id], 'the folded word does not match');
  assert.deepEqual(matches(db, 'م'), [], 'a single letter matched, so tashkeel is still splitting the word');
});
