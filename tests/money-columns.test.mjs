// The money list is one array that drives a migration, a schema check and a trigger set, so a wrong entry
// is multiplied by 100 in a column nobody reads yet and stays invisible until the day the old column is
// dropped. rent_min and rent_max were exactly that: duration bounds in months, mirrored as months x 100.
//
// WHAT THIS FILE DOES NOT COVER: it builds a database from scratch, so it cannot speak for a database
// that already ran migration 12 with the old list and therefore already has rent_min_minor holding
// months x 100. The guard for that case is migration 22, which drops the two columns and their four
// triggers, and `tests/migration-upgrade.test.mjs` is the test that walks a database up from an older
// version and asserts they are gone. This file is the "never created again" half; that one is the
// "cleaned up where it already exists" half.
//
// Two assertions, and they fail for different reasons on purpose:
//   1. the shape of the name - a bound or a count is not an amount, whatever the code does with it;
//   2. the built database - no minor twin column and no trigger may exist for a non-amount, because the
//      trigger set is what turns a wrong entry into stored wrong data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MONEY_COLUMNS, MINOR_PER_EGP } from '../server/money.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-money-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?money=${Date.now()}`);
const template = appDb.serialize();
let seq = 0;
function fresh() {
  const file = path.join(dir, `m${seq++}.db`);
  fs.writeFileSync(file, template);
  return new Database(file);
}
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
const triggerNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map((r) => r.name);

test('no entry in MONEY_COLUMNS is a bound or a count', () => {
  // rate and total are amounts; min, max, periods, count and the units are not. The pattern is the rule,
  // not a list of today's mistakes, so the next duration bound is caught the same way.
  const notAnAmount = /(^|_)(min|max|count|periods?|qty|quantity|days?|weeks?|months?|years?|limit)$/;
  const wrong = MONEY_COLUMNS.filter(({ column }) => notAnAmount.test(column)).map(({ table, column }) => `${table}.${column}`);
  assert.deepEqual(wrong, [], `these are not amounts: ${wrong.join(', ')}`);
});

test('a database built from these migrations has no minor twin for a duration bound', () => {
  const db = fresh();
  const cols = columns(db, 'listings');
  for (const bad of ['rent_min_minor', 'rent_max_minor']) {
    assert.equal(cols.has(bad), false, `${bad} must not exist: it would store months x ${MINOR_PER_EGP}`);
  }
  const triggers = triggerNames(db);
  for (const bad of ['listings_rent_min_minor_ai', 'listings_rent_max_minor_ai']) {
    assert.equal(triggers.includes(bad), false, `${bad} must not exist`);
  }
});

test('every money column that exists still has its minor twin and its triggers', () => {
  const db = fresh();
  const triggers = triggerNames(db);
  let checked = 0;
  for (const { table, column, minor } of MONEY_COLUMNS) {
    if (!columns(db, table).has(column)) continue;
    checked += 1;
    assert.equal(columns(db, table).has(minor), true, `${table}.${minor} is missing`);
    assert.equal(triggers.includes(`${table}_${column}_minor_ai`), true, `${table}_${column}_minor_ai is missing`);
    assert.equal(triggers.includes(`${table}_${column}_minor_au`), true, `${table}_${column}_minor_au is missing`);
  }
  assert.ok(checked >= 8, `only ${checked} money columns were checked, the list or the schema moved`);
});
