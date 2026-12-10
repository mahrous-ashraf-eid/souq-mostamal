// The equivalence between the old nested trigger and the flat one, as a property instead of a paragraph.
//
// Migration 21 replaced a trigger that folded text with 34 nested REPLACE calls by 34 separate statements
// against a staging table. The claim that they produce the same text was measured once by hand and
// written into a comment, and after the first run the old text is gone from every database - so every
// later run would report zero drift because there is nothing left to differ from.
//
// `test/fixtures/search-triggers-v20.sql` is the version-20 trigger text exactly as it sat in
// sqlite_master, extracted from a database built from these migrations. This test runs both triggers over
// the same corpus and compares the indexed text row for row, so the equivalence fails loudly if either
// side ever changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'search-triggers-v20.sql');
// The fixture is the only copy of the old text that exists after the migration has run anywhere, so it is
// pinned: an edit to it has to be a visible edit here, not a quiet one in a file nothing reads.
const FIXTURE_SHA256 = '324de85f89d0c7ab2a35dd995f2b71464f6afcae3243a57893f738c466102345';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-equiv-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?eq=${Date.now()}`);
const { normalizeSearchText } = await import('../server/migrations.js');
const template = appDb.serialize();
let seq = 0;
function fresh() {
  const file = path.join(dir, `e${seq++}.db`);
  fs.writeFileSync(file, template);
  const db = new Database(file);
  db.prepare("INSERT OR IGNORE INTO users (id,name,phone,pin) VALUES (1,'بائع','01000000001','x')").run();
  db.prepare("INSERT OR IGNORE INTO categories (id,slug,name_ar,icon) VALUES (1,'phones','موبايلات','📱')").run();
  return db;
}

// The hard cases, not just the easy ones: the rules exist for Arabic orthography, for digits in two
// scripts, and the case they do not cover (non-ASCII uppercase) is here so a future change to it is
// visible as a change rather than as silence.
const CORPUS = [
  ['آيفون ١٢ برو ماكس ابيض', 'موبايل مستعمل بحالة ممتازة'],
  ['إحسان احمد', 'شقة للإيجار في المحلة'],
  ['مدرسة', 'قريبة من المدارس'],
  ['مُسْتَعْمَل', 'بحالة جيدة'],
  ['ـتـطـويـل', 'حروف ممدودة'],
  ['سامسونج جالاكسي S21', 'معاه الضمان'],
  ['İstanbul', 'dotted capital I'],
  ['ÉLÉGANT', 'accents'],
  ['١٢٣٤٥', 'أرقام هندية'],
  ['۱۲۳۴۵', 'أرقام فارسية'],
  ['دراجة', ''],
  // listings.description is NOT NULL, so a NULL description is not a reachable case: the empty string
  // is the closest the schema allows, and it is here rather than a null that would fail the insert.
  ['سيارة', ''],
  ['', 'عنوان فاضي'],
  ['عرض "خاص" 50%', "بنسبة 50% 'خصم'"],
  ['ا'.repeat(300), 'وصف طويل'],
];

function corpusRows(db, insertInto) {
  const rows = [];
  for (const [title, description] of CORPUS) {
    const id = db.prepare('INSERT INTO listings (user_id,title,description,price,category_id,status) VALUES (1,?,?,1000,1,\'active\')').run(title, description).lastInsertRowid;
    rows.push(id);
  }
  return rows;
}

const indexText = (db, ids) => ids.map((id) => {
  const row = db.prepare('SELECT title, description FROM listings_fts WHERE rowid=?').get(id);
  return { id, title: row ? row.title : null, description: row ? row.description : null };
});

test('the fixture is the file that was extracted from version 20', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  assert.equal(crypto.createHash('sha256').update(text).digest('hex'), FIXTURE_SHA256, 'the v20 trigger fixture has changed');
  assert.match(text, /CREATE TRIGGER listings_fts_ai/);
  assert.match(text, /REPLACE\(/i);
});

test('the old trigger text nests 37 deep and the new one does not', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  let depth = 0, max = 0;
  for (const ch of text) { if (ch === '(') { depth += 1; if (depth > max) max = depth; } else if (ch === ')') depth -= 1; }
  assert.equal(max, 37, `the fixture measures ${max}`);
  const db = fresh();
  const now = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'listings_fts_%'").all().map((r) => r.sql).join('\n');
  let d2 = 0, m2 = 0;
  for (const ch of now) { if (ch === '(') { d2 += 1; if (d2 > m2) m2 = d2; } else if (ch === ')') d2 -= 1; }
  assert.ok(m2 <= 4, `the new triggers measure ${m2}`);
});

test('the old trigger and the new rules write the same text, row for row', () => {
  // Old side: a database at the current version, with its triggers replaced by the version-20 text.
  const oldDb = fresh();
  for (const trg of ['listings_fts_ai', 'listings_fts_au', 'listings_fts_ad']) oldDb.exec(`DROP TRIGGER IF EXISTS ${trg}`);
  oldDb.exec('DROP TABLE IF EXISTS listings_fts');
  const fixture = fs.readFileSync(FIXTURE, 'utf8');
  // Only the trigger bodies and the virtual table itself, matched as whole statements: splitting on ';'
  // is wrong here because a trigger body contains semicolons between BEGIN and END, and the fixture also
  // carries the five fts5 shadow tables as they appeared in sqlite_master, which fts5 creates itself when
  // the virtual table is declared. Replaying those would be replaying the storage format, not the
  // expression under test.
  const triggerStmts = fixture.match(/CREATE\s+TRIGGER\s+listings_fts_\w+\s+[^]*?\bEND\s*;/gi) || [];
  const tableStmts = fixture.match(/CREATE\s+VIRTUAL\s+TABLE\s+listings_fts\s+USING\s+fts5\([^)]*\)\s*;/gi) || [];
  assert.equal(triggerStmts.length, 3, 'the fixture must carry all three triggers');
  assert.equal(tableStmts.length, 1, 'the fixture must carry the index definition');
  for (const stmt of [...tableStmts, ...triggerStmts]) oldDb.exec(stmt);
  const oldIds = corpusRows(oldDb);
  const oldText = indexText(oldDb, oldIds);

  // New side: the triggers the migration installs.
  const newDb = fresh();
  const newIds = corpusRows(newDb);
  const newText = indexText(newDb, newIds);

  assert.equal(oldText.length, CORPUS.length);
  assert.equal(newText.length, CORPUS.length);
  // Migration 23 added two fold rules on purpose (the dotted capital I and the dotless i), so exactly one
  // corpus row is now SUPPOSED to differ. It is named here rather than dropped from the corpus, because a
  // row that quietly stopped being compared is how a corpus stops covering what its name says. Every other
  // row still has to agree character for character, and the one that does not has to differ in exactly the
  // way the rule says.
  const TURKISH_I = 6;
  for (let i = 0; i < CORPUS.length; i += 1) {
    if (i === TURKISH_I) continue;
    assert.equal(newText[i].title, oldText[i].title, `title differs for ${JSON.stringify(CORPUS[i][0])}`);
    assert.equal(newText[i].description, oldText[i].description, `description differs for ${JSON.stringify(CORPUS[i][1])}`);
  }
  assert.equal(oldText[TURKISH_I].title, 'İstanbul', 'the v20 trigger kept the dotted capital I');
  assert.equal(newText[TURKISH_I].title, 'istanbul', 'migration 23 folds the dotted capital I to i');
  // The corpus has to be doing work: if every row indexed to the empty string the comparison above would
  // pass while proving nothing.
  const nonEmpty = newText.filter((r) => (r.title || '').length > 0).length;
  assert.ok(nonEmpty >= CORPUS.length - 1, `only ${nonEmpty} of ${CORPUS.length} rows indexed to any text`);
});

test('the folding is applied at all: a corpus row is findable by a folded query', () => {
  const db = fresh();
  const ids = corpusRows(db);
  const hits = db.prepare('SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?').all('احسان');
  assert.ok(hits.some((h) => h.rowid === ids[1]), 'إحسان did not fold to احسان');
});

// The reason migration 23 exists, as a search rather than as a row comparison: the row was indexed as
// `İstanbul` before and no folded query could reach it. This asks the index the question a seller asks.
test('a listing titled with a dotted capital I is findable by a plain ascii query', () => {
  const db = fresh();
  const ids = corpusRows(db);
  // The query goes through the same fold the app uses (server/index.js calls normalizeSearchText before
  // it builds a MATCH), so this measures the path a seller's typing actually takes, not a raw string.
  for (const q of ['istanbul', 'İstanbul', 'İSTANBUL']) {
    const hits = db.prepare('SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?').all(normalizeSearchText(q));
    assert.ok(hits.some((h) => h.rowid === ids[6]), `${q} did not find the İstanbul row`);
  }
});
