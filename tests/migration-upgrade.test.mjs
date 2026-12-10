// Upgrade tests: a real database from the last shipped release, with rows in it, taken to the current
// schema. The point is not that the migrations run. It is that nothing is lost, nothing is silently
// reinterpreted, a failure leaves the database where it was, and a database built fresh and one upgraded
// from an old snapshot end up the same shape instead of merely similar.
//
// The fixture (test/fixtures/legacy-v1.0.10.sqlite) was produced by the code as it shipped: schema
// version 10, money stored as REAL pounds, no `_minor` columns, and a handful of rows chosen to cover the
// cases that break a conversion: a whole price, a price under one pound, a price with piastres, a rent
// listing with min/max/deposit, an offer with a counter-offer, a rent request whose total is rate x
// periods, and one price with half a piastre in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MIGRATIONS, LATEST_VERSION, runMigrations, currentVersion } from '../server/migrations.js';
import { checkSchema } from '../server/schema-check.js';
import { MONEY_COLUMNS, MINOR_PER_EGP } from '../server/money.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures', 'legacy-v1.0.10.sqlite');

function copyFixture(name = 'upgrade') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `souq-upgrade-${name}-`));
  const file = path.join(dir, `${name}.db`);
  fs.copyFileSync(FIXTURE, file);
  return { db: new Database(file), file, dir };
}

// The database a brand new install builds: db.js in a child process against an empty folder, exactly
// what happens on a first boot.
function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-fresh-'));
  const script = `
    const m = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
    process.stdout.write(String(m.default.pragma('user_version', { simple: true })));
  `;
  const env = { ...process.env, SOUQ_DATA_DIR: dir };
  delete env.SOUQ_DB;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(Number(out.stdout.trim()), LATEST_VERSION);
  return new Database(path.join(dir, 'souq.db'), { readonly: true });
}

// Every CHECK constraint in a CREATE TABLE text, with its nested parentheses kept.
function checksOf(sql) {
  const found = [];
  const re = /CHECK\s*\(/gi;
  let match;
  while ((match = re.exec(sql))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < sql.length && depth > 0) {
      if (sql[i] === '(') depth += 1;
      else if (sql[i] === ')') depth -= 1;
      i += 1;
    }
    found.push(sql.slice(re.lastIndex, i - 1).replace(/\s+/g, ' ').trim().toLowerCase());
  }
  return [...new Set(found)].sort();
}

// A structural description of the whole database: what a person means by "the same schema". Column order
// is not part of it, a duplicated CHECK is not part of it, and neither is the text formatting.
function structure(db) {
  const out = {};
  for (const { name, sql } of db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    out[name] = {
      columns: db.prepare(`PRAGMA table_info(${name})`).all().map((c) => `${c.name}:${(c.type || '').toLowerCase()}:${c.notnull ? 'nn' : ''}:pk${c.pk || 0}:${c.dflt_value === null ? '' : String(c.dflt_value).replace(/\s+/g, ' ').toLowerCase()}`).sort(),
      checks: checksOf(sql || ''),
      fks: db.prepare(`PRAGMA foreign_key_list(${name})`).all().map((f) => `${f.from}->${f.table}.${f.to}:${f.on_delete}/${f.on_update}`).sort(),
      uniques: db.prepare(`PRAGMA index_list(${name})`).all().filter((i) => i.unique).map((i) => db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name).join(',')).sort(),
    };
  }
  out.__triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name").all().map((r) => r.name);
  out.__indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name").all().map((r) => r.name);
  return out;
}

test('a database from the last release upgrades to the current version', () => {
  const { db } = copyFixture('version');
  assert.equal(currentVersion(db), 10, 'the fixture must start where the last release left it');
  const result = runMigrations(db, { check: false });
  assert.deepEqual(result.applied, MIGRATIONS.filter((m) => m.version > 10).map((m) => m.version));
  assert.equal(currentVersion(db), LATEST_VERSION);
  const report = checkSchema(db, { latestVersion: LATEST_VERSION });
  assert.equal(report.ok, true, report.problems.join('; '));
  assert.deepEqual(report.warnings, []);
  db.close();
});

test('a fresh database and an upgraded one end up with the same schema', () => {
  const fresh = freshDb();
  const { db: upgraded } = copyFixture('shape');
  runMigrations(upgraded, { check: false });
  const a = structure(fresh);
  const b = structure(upgraded);
  assert.deepEqual(Object.keys(b), Object.keys(a), 'the upgraded database has different tables, triggers or indexes');
  for (const key of Object.keys(a)) {
    assert.deepEqual(b[key], a[key], `${key} differs between a fresh database and an upgraded one`);
  }
  fresh.close();
  upgraded.close();
});

test('running the upgrade a second time changes nothing, and the log records every version once', () => {
  const { db } = copyFixture('twice');
  runMigrations(db, { check: false });
  const version = currentVersion(db);
  const rows = db.prepare('SELECT version, name FROM migration_log ORDER BY version').all();
  const second = runMigrations(db, { check: false });
  assert.deepEqual(second.applied, []);
  assert.equal(currentVersion(db), version);
  assert.deepEqual(db.prepare('SELECT version, name FROM migration_log ORDER BY version').all(), rows);
  // The versions that ran before the log existed are backfilled, so the log explains the whole schema
  // and not just the part that happened after someone started writing it down.
  assert.deepEqual(rows.map((r) => r.version), MIGRATIONS.map((m) => m.version));
});

test('a migration that fails leaves the database on the version it was on', () => {
  const { db } = copyFixture('atomic');
  const exploding = {
    version: LATEST_VERSION + 1,
    name: 'deliberately-broken',
    up(conn) {
      conn.exec('CREATE TABLE half_done (x)');
      throw new Error('boom');
    },
  };
  MIGRATIONS.push(exploding);
  try {
    assert.throws(() => runMigrations(db, { check: false }), /boom/);
  } finally {
    MIGRATIONS.pop();
  }
  assert.equal(currentVersion(db), LATEST_VERSION);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='half_done'").get().n, 0, 'the failed migration left a table behind');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM migration_log WHERE version=?').get(exploding.version).n, 0);
  db.close();
});

test('a database newer than the code is refused instead of being opened', () => {
  const { db } = copyFixture('downgrade');
  db.pragma(`user_version = ${LATEST_VERSION + 5}`);
  assert.throws(() => runMigrations(db, { check: false }), /older than the data/);
  db.close();
});

test('unique constraints survive the table rebuilds', () => {
  const { db } = copyFixture('unique');
  runMigrations(db, { check: false });
  // users.phone UNIQUE and conversations UNIQUE(listing_id, buyer_id) are table constraints, not indexes:
  // the first version of the rebuild helper dropped both, and nothing failed until a duplicate arrived.
  assert.throws(() => db.prepare("INSERT INTO users (name,phone,pin) VALUES ('x','01000000001','s1:a:b')").run(), /UNIQUE/);
  assert.throws(() => db.prepare('INSERT INTO conversations (listing_id,buyer_id,seller_id) VALUES (1,2,1)').run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO categories (slug,name_ar,icon) VALUES ('phones','x','y')").run(), /UNIQUE/);
  db.close();
});

test('every price keeps its value when it becomes an integer count of piastres', () => {
  const { db } = copyFixture('money');
  runMigrations(db, { check: false });
  const prices = db.prepare('SELECT id, price, price_minor FROM listings ORDER BY id').all();
  // 100.005 is stored as 100.0050000000000025, so it is a hair over half a piastre and rounds up: the
  // conversion follows the number that is actually in the database, not the one on the receipt.
  assert.deepEqual(prices.map((r) => r.price_minor), [25000, 50, 123456, 199999, 10001]);
  for (const row of prices) assert.equal(row.price_minor, Math.round(row.price * MINOR_PER_EGP));
  // The sum is the sum of what people typed, to the piastre: that is the whole reason for the change.
  assert.equal(db.prepare('SELECT SUM(price_minor) AS s FROM listings').get().s, 25000 + 50 + 123456 + 199999 + 10001);

  assert.equal(db.prepare('SELECT amount_minor FROM offers WHERE id=1').get().amount_minor, 24050);
  assert.equal(db.prepare('SELECT counter_amount_minor FROM offers WHERE id=1').get().counter_amount_minor, 24500);
  assert.equal(db.prepare('SELECT amount_minor FROM offers WHERE id=2').get().amount_minor, 25000);
  assert.equal(db.prepare('SELECT total_minor, rate_minor FROM rent_requests WHERE id=1').get().total_minor, 60100);
  assert.equal(db.prepare('SELECT rate_minor FROM rent_requests WHERE id=1').get().rate_minor, 15025);
  assert.equal(db.prepare('SELECT max_budget_minor FROM wanted_posts WHERE id=1').get().max_budget_minor, 500000);
  assert.deepEqual(db.prepare('SELECT price_minor FROM price_history ORDER BY id').all().map((r) => r.price_minor), [26000, 0]);
  assert.equal(db.prepare('SELECT rent_deposit_minor FROM listings WHERE id=4').get().rent_deposit_minor, 100000);
  // rent_min_minor and rent_max_minor are gone as of migration 22: they were months x 100 for a duration
  // bound that is not money. This assertion moved from "the twin has the value" to "the twin does not
  // exist", because that is the decision now (§14.1: the test changes with the decision, and says why).
  const listingCols = new Set(db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name));
  assert.equal(listingCols.has('rent_min_minor'), false);
  assert.equal(listingCols.has('rent_max_minor'), false);

  // Half a piastre cannot be stored, so it is rounded and named in the migration log rather than lost.
  const note = db.prepare('SELECT note FROM migration_log WHERE version=12').get().note;
  assert.match(note, /listings\.price#5=100\.005/, 'the rounded row must be named in the log');
  db.close();
});

test('the old pound column keeps the piastre column right while old code still writes it', () => {
  const { db } = copyFixture('trigger');
  runMigrations(db, { check: false });
  db.prepare("INSERT INTO listings (user_id,title,price,category_id) VALUES (1,'جديد',12.34,1)").run();
  const id = db.prepare('SELECT MAX(id) AS id FROM listings').get().id;
  assert.equal(db.prepare('SELECT price_minor FROM listings WHERE id=?').get(id).price_minor, 1234);
  db.prepare('UPDATE listings SET price=15 WHERE id=?').run(id);
  assert.equal(db.prepare('SELECT price_minor FROM listings WHERE id=?').get(id).price_minor, 1500);
  // an update that does not touch money does not touch the twin either
  db.prepare("UPDATE listings SET title='اسم تاني' WHERE id=?").run(id);
  assert.equal(db.prepare('SELECT price_minor FROM listings WHERE id=?').get(id).price_minor, 1500);
  // and a row that says one thing in pounds and another in piastres is reported at startup
  db.prepare('UPDATE listings SET price_minor=1 WHERE id=?').run(id);
  const report = checkSchema(db, { latestVersion: LATEST_VERSION });
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((w) => w.includes('listings.price_minor disagrees')), report.warnings.join('; '));
  db.close();
});

test('a database missing a column an old migration expects is upgraded, not refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-trimmed-'));
  const db = new Database(path.join(dir, 'trimmed.db'));
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE devices (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, platform TEXT NOT NULL, token TEXT NOT NULL);
    CREATE TABLE violations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL);
    CREATE TABLE blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, family TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL);
    INSERT INTO users (id,name,phone,pin) VALUES (1,'قديم','01000000077','s1:a:b');
    INSERT INTO devices (id,user_id,platform,token) VALUES (1,1,'android','tok-old');
  `);
  const result = runMigrations(db, { check: false });
  assert.ok(result.applied.includes(3));
  const device = db.prepare('SELECT * FROM devices WHERE id=1').get();
  assert.equal(device.token, 'tok-old');
  assert.equal(device.app_version, '');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  db.close();
});
