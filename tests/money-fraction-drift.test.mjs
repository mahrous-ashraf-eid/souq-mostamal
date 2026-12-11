// The drift check has to be able to fail for the input it guards.
//
// The defect: schema-check compared ROUND(column * 100) against the twin that the trigger had filled with
// that same formula, so it compared a value to itself. Architect ran it against a database holding
// rent_deposit = 250.004 and got `ok: true, warnings: []`. A check that recomputes the value it checks is
// not a check.
//
// This file plants the fraction and requires the check to say so. It needs SOUQ_DB (the server's own
// database, set by test/with-server.cjs) and it puts every row it touches back.
import Database from 'better-sqlite3';
import { checkSchema } from '../server/schema-check.js';
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;

if (!process.env.SOUQ_DB) {
  console.error('money-fraction-drift.test.mjs needs SOUQ_DB. Run it through the harness: node test/with-server.cjs tests/money-fraction-drift.test.mjs');
  process.exit(2);
}
const db = new Database(process.env.SOUQ_DB);

// a clean database first, so the red below cannot be the ordinary state of the file
const clean = checkSchema(db);
ok('a clean database passes the drift check', clean.problems.length === 0, JSON.stringify(clean.problems).slice(0, 200));

const row = db.prepare('SELECT id, rent_deposit FROM listings ORDER BY id LIMIT 1').get();
ok('there is a listing to plant the fraction on', !!row, 'no listing row in the harness database');
const before = row.rent_deposit;

try {
  // 250.004 pounds: the exact value architect measured through POST /api/listings
  db.prepare('UPDATE listings SET rent_deposit = 250.004 WHERE id = ?').run(row.id);
  const planted = checkSchema(db);
  const named = planted.problems.some((p) => p.includes('listings.rent_deposit') && p.includes('whole number of piastres'));
  ok('a pounds column holding a fraction of a piastre is a problem', named, JSON.stringify(planted.problems).slice(0, 300));
  ok('and the report is not ok', planted.ok === false, `ok=${planted.ok}`);
} finally {
  db.prepare('UPDATE listings SET rent_deposit = ? WHERE id = ?').run(before, row.id);
}

const restored = checkSchema(db);
ok('after the row is put back the check is clean again', restored.problems.length === 0, JSON.stringify(restored.problems).slice(0, 200));
ok('the restored value is what it was', db.prepare('SELECT rent_deposit FROM listings WHERE id=?').get(row.id).rent_deposit === before);

gate.report();
process.exit(gate.state.failed ? 1 : 0);
