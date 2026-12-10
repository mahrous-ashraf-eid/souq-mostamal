// Migration 21 exists for a reason that has nothing to do with search results: the stored trigger text
// used to nest 34 REPLACE calls, and a SQLite build with a smaller parser stack could not read the file
// at all. better-sqlite3 allows 400 levels, Python 3.37.2 allows 26, so a backup of the application
// database opened by any other tool came back "malformed database schema (listings_fts_ai) - parser
// stack overflow". A backup only the app can read is not a backup.
//
// Measured on the tree before this test was written, on a database built by db.js at version 20:
//   python3 -c "sqlite3.connect(...).execute('select count(*) from listings_fts')"
//   -> DatabaseError: malformed database schema (listings_fts_ai) - parser stack overflow
// and after migration 21 the same command returns the row and `integrity_check` says ok.
//
// So this file asserts the property that matters (an outside tool can open the file) and the property
// that keeps it true (nothing stored in sqlite_master nests deeper than a small constant), plus the
// equivalence that makes the rewrite safe (the index text is exactly what the rules say it is).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { currentVersion, LATEST_VERSION, SEARCH_FOLD_RULES, normalizeSearchText } from '../server/migrations.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-depth-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?depth=${Date.now()}`);
const template = appDb.serialize();
let seq = 0;
function fresh() {
  const file = path.join(dir, `d${seq++}.db`);
  fs.writeFileSync(file, template);
  const db = new Database(file);
  db.prepare("INSERT OR IGNORE INTO users (id,name,phone,pin) VALUES (1,'بائع','01000000001','x')").run();
  db.prepare("INSERT OR IGNORE INTO categories (id,slug,name_ar,icon) VALUES (1,'phones','موبايلات','📱')").run();
  return db;
}
const insert = (db, id, title, desc = 'موبايل مستعمل') => db.prepare(
  'INSERT INTO listings (id,user_id,category_id,title,description,price,status) VALUES (?,1,1,?,?,5000,\'active\')',
).run(id, title, desc);

// The deepest paren nesting in the stored trigger text, which is what the parser stack has to survive.
function deepestNesting(sql) {
  let depth = 0, max = 0;
  for (const ch of sql) {
    if (ch === '(') { depth += 1; if (depth > max) max = depth; } else if (ch === ')') depth -= 1;
  }
  return max;
}

const storedTriggers = (db) => db.prepare(
  "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'listings_fts_%' ORDER BY name",
).all();

test('the database is at the version that flattened the triggers', () => {
  const db = fresh();
  // LATEST_VERSION, not the number 21: migration 22 came after this one and a later migration must not
  // turn this red. What this file needs is "the flattening has happened", which is any version >= 21.
  assert.ok(currentVersion(db) >= 21 && currentVersion(db) === LATEST_VERSION, `version ${currentVersion(db)}`);
  assert.equal(storedTriggers(db).length, 3, 'three triggers: insert, update, delete');
});

test('no stored trigger nests deeper than 4 levels', () => {
  const db = fresh();
  const worst = Math.max(...storedTriggers(db).map((t) => deepestNesting(t.sql)));
  // 4, not 26: the point of the bound is to catch a return to the nested folding, not to sit one below
  // the smallest parser stack that has to read this file. The old text measured 35.
  assert.ok(worst <= 4, `deepest nesting in sqlite_master is ${worst}`);
});

test('every folding rule is in the stored text, as a replace() pair', () => {
  const db = fresh();
  const sql = storedTriggers(db).map((t) => t.sql).join('\n');
  const pairs = [...sql.matchAll(/replace\(\s*\w+\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*\)/g)].map((m) => `${m[1]}->${m[2]}`);
  const expected = SEARCH_FOLD_RULES.map(([from, to]) => `${from}->${to}`);
  for (const rule of expected) {
    assert.ok(pairs.includes(rule), `rule missing from the stored triggers: ${rule}`);
  }
});

test('the index text is exactly what the folding rules produce', () => {
  const db = fresh();
  insert(db, 1, 'آيفون ١٢ برو ماكس ابيض');
  const row = db.prepare('SELECT title, description FROM listings_fts WHERE rowid=1').get();
  assert.equal(row.title, normalizeSearchText('آيفون ١٢ برو ماكس ابيض'));
  assert.equal(row.description, normalizeSearchText('موبايل مستعمل'));
});

test('an update rewrites the index text and leaves nothing in the staging table', () => {
  const db = fresh();
  insert(db, 2, 'سامسونج جالاكسي');
  db.prepare("UPDATE listings SET title='نوكيا ٣٣١٠' WHERE id=2").run();
  const row = db.prepare('SELECT title FROM listings_fts WHERE rowid=2').get();
  assert.equal(row.title, normalizeSearchText('نوكيا ٣٣١٠'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM listings_search').get().n, 0, 'the staging table holds nothing at rest');
});

test('python 3.37.2 opens the migrated database and reports it sound', () => {
  const db = fresh();
  insert(db, 3, 'لابتوب لينوفو');
  const file = db.name;
  db.close();
  const py = spawnSync('python3', ['-c', [
    'import sqlite3,sys',
    'c=sqlite3.connect(sys.argv[1])',
    'n=c.execute("select count(*) from listings_fts").fetchone()[0]',
    'ok=c.execute("pragma integrity_check").fetchone()[0]',
    'print(n, ok)',
  ].join('\n'), file], { encoding: 'utf8' });
  assert.equal(py.status, 0, `python could not open the database: ${(py.stderr || '').trim()}`);
  assert.match(py.stdout.trim(), /^1 ok$/, `python said: ${py.stdout.trim()}`);
});

test('a nested trigger put back by hand is refused by both checks', () => {
  // The bite. Rewrite the insert trigger the way migration 20 stored it: one INSERT with 34 REPLACEs
  // nested inside each other. This is what the tree looked like before migration 21, and it is what
  // someone would get back by restoring an old trigger from a dump.
  const db = fresh();
  let expr = 'LOWER(new.title)';
  for (const [from, to] of SEARCH_FOLD_RULES) expr = `REPLACE(${expr},'${from}','${to}')`;
  db.exec('DROP TRIGGER listings_fts_ai');
  db.exec(`CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
    INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${expr}, '');
  END`);
  const worst = Math.max(...storedTriggers(db).map((t) => deepestNesting(t.sql)));
  assert.ok(worst > 4, 'the depth check has to see the nested form');
  insert(db, 4, 'آيفون');
  const file = db.name;
  db.close();
  const py = spawnSync('python3', ['-c', [
    'import sqlite3,sys',
    'c=sqlite3.connect(sys.argv[1])',
    'print(c.execute("select count(*) from listings_fts").fetchone()[0])',
  ].join('\n'), file], { encoding: 'utf8' });
  assert.notEqual(py.status, 0, 'python 3.37.2 has to refuse the nested trigger text');
  assert.match(py.stderr, /parser stack overflow|malformed database schema/);
});
