// Schema migrations: fresh database, repeated run, real foreign keys, real CHECKs, and the upgrade of
// an old database that already holds rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { MIGRATIONS, LATEST_VERSION, runMigrations, currentVersion } from '../server/migrations.js';
import { checkSchema, REQUIRED_INDEXES } from '../server/schema-check.js';

// The five tables as they looked before this change: no foreign keys at all.
function legacyFive(db) {
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name_ar TEXT NOT NULL, icon TEXT NOT NULL, sort INTEGER DEFAULT 0);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price REAL NOT NULL, negotiable INTEGER DEFAULT 1, category_id INTEGER NOT NULL REFERENCES categories(id), condition TEXT NOT NULL DEFAULT 'جيد', governorate TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', featured INTEGER DEFAULT 0, views INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, listing_id INTEGER, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE saved_searches (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, label TEXT NOT NULL, query TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wanted_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL, seller_id INTEGER NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', counter_amount REAL, note TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), responded_at TEXT, buyer_confirmed_at TEXT, handover INTEGER DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, body TEXT);
    CREATE TABLE price_history (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER, price INTEGER, changed_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE devices (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, platform TEXT NOT NULL, token TEXT NOT NULL, app_version TEXT DEFAULT '', locale TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), last_seen_at TEXT DEFAULT (datetime('now')), revoked_at TEXT);
    CREATE TABLE violations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, listing_id INTEGER, kind TEXT NOT NULL, admin_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, family TEXT NOT NULL, device_id TEXT, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, rotated_at INTEGER, revoked_at INTEGER, replaced_by TEXT, reused_at INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER, detail TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
  `);
}

function tmpDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-'));
  return { db: new Database(path.join(dir, `${name}.db`)), dir };
}

let appDb = null;

test('the schema the app builds on is migrated to the latest version', () => {
  // db.js is imported in a child process against a brand new data folder: exactly what a fresh
  // install does. A child keeps this honest when the suite already has a server holding a database.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-app-'));
  const script = `
    const m = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
    const { checkSchema } = await import(${JSON.stringify(new URL('../server/schema-check.js', import.meta.url).href)});
    const { LATEST_VERSION } = await import(${JSON.stringify(new URL('../server/migrations.js', import.meta.url).href)});
    const report = checkSchema(m.default, { latestVersion: LATEST_VERSION });
    process.stdout.write(JSON.stringify({
      version: m.default.pragma('user_version', { simple: true }),
      latest: LATEST_VERSION,
      applied: m.MIGRATION_RESULT.applied,
      ok: report.ok,
      problems: report.problems,
      warnings: report.warnings,
    }));
  `;
  // SOUQ_DB wins over SOUQ_DATA_DIR inside db.js, so it must be cleared or the child would open the
  // suite's own database instead of a new one.
  const env = { ...process.env, SOUQ_DATA_DIR: dir };
  delete env.SOUQ_DB;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const got = JSON.parse(out.stdout.trim());
  assert.equal(got.version, got.latest);
  assert.deepEqual(got.applied, MIGRATIONS.map((m) => m.version));
  assert.equal(got.ok, true, got.problems.join('; '));
  assert.deepEqual(got.warnings, []);
});

test('the app database can be opened by this process for the structural checks below', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-app2-'));
  delete process.env.SOUQ_DB;
  process.env.SOUQ_DATA_DIR = dir;
  const mod = await import(`../server/db.js?app=${Date.now()}`);
  appDb = mod.default;
  assert.equal(currentVersion(appDb), LATEST_VERSION);
});

test('running the migrations again changes nothing', () => {
  const { db } = tmpDb('idempotent');
  const first = runMigrations(db, { check: false });
  assert.deepEqual(first.applied, MIGRATIONS.map((m) => m.version));
  const second = runMigrations(db, { check: false });
  assert.deepEqual(second.applied, []);
  assert.equal(currentVersion(db), LATEST_VERSION);
});

test('the five tables that had no foreign key now point at users', () => {
  const { db } = tmpDb('fk');
  legacyFive(db);
  runMigrations(db, { check: false });
  const expect = {
    devices: { user_id: ['users', 'CASCADE'] },
    // the moderation record must outlive the account (retention policy), so these go NULL, not away
    violations: { user_id: ['users', 'SET NULL'], listing_id: ['listings', 'SET NULL'], admin_id: ['users', 'SET NULL'] },
    blocks: { blocker_id: ['users', 'CASCADE'], blocked_id: ['users', 'CASCADE'] },
    refresh_tokens: { user_id: ['users', 'CASCADE'] },
    audit_log: { admin_id: ['users', 'SET NULL'] },
  };
  for (const [table, cols] of Object.entries(expect)) {
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    for (const [col, [target, rule]] of Object.entries(cols)) {
      const fk = fks.find((f) => f.from === col);
      assert.ok(fk, `${table}.${col} has no foreign key`);
      assert.equal(fk.table, target);
      assert.equal(String(fk.on_delete).toUpperCase(), rule);
    }
  }
});

test('deleting a user removes their devices, blocks and tokens, and keeps the moderation record', () => {
  const { db } = tmpDb('cascade');
  legacyFive(db);
  runMigrations(db, { check: false });
  db.prepare("INSERT INTO users (id,name,phone,pin,is_admin) VALUES (1,'أ','01000000001','x',1)").run();
  db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (2,'ب','01000000002','x')").run();
  db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦')").run();
  db.prepare("INSERT INTO listings (id,user_id,title,price,category_id) VALUES (1,2,'إعلان',100,1)").run();
  db.prepare("INSERT INTO devices (user_id,platform,token) VALUES (2,'android','tok')").run();
  db.prepare("INSERT INTO violations (user_id,listing_id,kind) VALUES (2,1,'spam')").run();
  db.prepare('INSERT INTO blocks (blocker_id,blocked_id) VALUES (2,1)').run();
  db.prepare("INSERT INTO refresh_tokens (id,user_id,family,token_hash,created_at,expires_at) VALUES ('t',2,'f','h',1,2)").run();
  db.prepare("INSERT INTO audit_log (admin_id,action) VALUES (2,'ban')").run();

  db.prepare('DELETE FROM users WHERE id=2').run();

  assert.equal(db.prepare('SELECT COUNT(*) n FROM devices').get().n, 0);
  // the moderation record survives the account: user_id goes NULL, the row stays (retention policy)
  const viol = db.prepare('SELECT user_id, kind FROM violations').all();
  assert.equal(viol.length, 1);
  assert.equal(viol[0].user_id, null);
  assert.equal(viol[0].kind, 'spam');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM blocks').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM refresh_tokens').get().n, 0);
  const audit = db.prepare('SELECT admin_id FROM audit_log').all();
  assert.equal(audit.length, 1, 'the audit row must survive the admin being deleted');
  assert.equal(audit[0].admin_id, null);
});

test('the CHECKs refuse the rows that used to slip through', () => {
  const { db } = tmpDb('checks');
  legacyFive(db);
  runMigrations(db, { check: false });
  db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000001','x')").run();
  assert.throws(() => db.prepare("INSERT INTO devices (user_id,platform,token) VALUES (1,'','tok')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO devices (user_id,platform,token) VALUES (1,'ios','')").run(), /CHECK/);
  assert.throws(() => db.prepare('INSERT INTO blocks (blocker_id,blocked_id) VALUES (1,1)').run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO refresh_tokens (id,user_id,family,token_hash,created_at,expires_at) VALUES ('x',1,'f','h',100,100)").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO violations (user_id,kind) VALUES (1,'')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO audit_log (admin_id,action) VALUES (1,'')").run(), /CHECK/);
  // a device for a user that does not exist is refused by the foreign key, not stored
  assert.throws(() => db.prepare("INSERT INTO devices (user_id,platform,token) VALUES (999,'ios','t')").run(), /FOREIGN KEY/);
});

test('every index the review asked for exists after the migration', () => {
  const { db } = tmpDb('indexes');
  legacyFive(db);
  runMigrations(db, { check: false });
  const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
  for (const name of REQUIRED_INDEXES) assert.ok(have.has(name), `missing index ${name}`);
});

test('an old database with rows upgrades in place and keeps them', () => {
  const { db } = tmpDb('legacy');
  // The pre-migration shape: no foreign keys on the five tables, no indexes on the hot paths.
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name_ar TEXT NOT NULL, icon TEXT NOT NULL, sort INTEGER DEFAULT 0);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price REAL NOT NULL, negotiable INTEGER DEFAULT 1, category_id INTEGER NOT NULL REFERENCES categories(id), condition TEXT NOT NULL DEFAULT 'جيد', governorate TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', featured INTEGER DEFAULT 0, views INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, listing_id INTEGER, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE saved_searches (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, label TEXT NOT NULL, query TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE wanted_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE offers (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL, buyer_id INTEGER NOT NULL, seller_id INTEGER NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', counter_amount REAL, note TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), responded_at TEXT, buyer_confirmed_at TEXT, handover INTEGER DEFAULT 0);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, body TEXT);
    CREATE TABLE devices (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, platform TEXT NOT NULL, token TEXT NOT NULL, app_version TEXT DEFAULT '', locale TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), last_seen_at TEXT DEFAULT (datetime('now')), revoked_at TEXT);
    CREATE TABLE violations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, listing_id INTEGER, kind TEXT NOT NULL, admin_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (blocker_id, blocked_id));
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, family TEXT NOT NULL, device_id TEXT, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, rotated_at INTEGER, revoked_at INTEGER, replaced_by TEXT, reused_at INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER, detail TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
    INSERT INTO users (id,name,phone,pin) VALUES (1,'قديم','01000000009','x');
    INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦');
    INSERT INTO listings (id,user_id,title,price,category_id) VALUES (1,1,'إعلان قديم',250,1);
    INSERT INTO devices (id,user_id,platform,token,app_version,locale) VALUES (7,1,'ios','oldtok','1.0','ar');
    INSERT INTO violations (id,user_id,listing_id,kind) VALUES (3,1,1,'spam');
    INSERT INTO audit_log (id,admin_id,action) VALUES (5,NULL,'old action');
  `);
  assert.equal(currentVersion(db), 0);

  const result = runMigrations(db, { check: false });
  assert.deepEqual(result.applied, MIGRATIONS.map((m) => m.version));
  assert.equal(currentVersion(db), LATEST_VERSION);

  const dev = db.prepare('SELECT * FROM devices WHERE id=7').get();
  assert.equal(dev.user_id, 1);
  assert.equal(dev.token, 'oldtok');
  assert.equal(dev.app_version, '1.0');
  assert.equal(db.prepare('SELECT kind FROM violations WHERE id=3').get().kind, 'spam');
  assert.equal(db.prepare('SELECT action FROM audit_log WHERE id=5').get().action, 'old action');
  const fks = db.prepare('PRAGMA foreign_key_list(devices)').all();
  assert.ok(fks.some((f) => f.from === 'user_id' && f.table === 'users'));
  // and the old row now obeys the new rule
  db.prepare('DELETE FROM users WHERE id=1').run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM devices').get().n, 0);
});

test('a structural problem is reported instead of being hidden', () => {
  const db = appDb;
  const before = checkSchema(db, { latestVersion: LATEST_VERSION });
  assert.equal(before.ok, true, before.problems.join('; '));
  db.exec('DROP INDEX idx_reports_status');
  const after = checkSchema(db, { latestVersion: LATEST_VERSION });
  assert.equal(after.ok, false);
  assert.ok(after.problems.some((p) => p.includes('idx_reports_status')));
  assert.throws(() => runMigrations(db, {}), /schema check failed/);
});

test('the money tables are rebuilt with every column kept, and a negative price is refused', () => {
  const { db } = tmpDb('money');
  legacyFive(db);
  // A column added later with ALTER TABLE: a hand-written rebuild would drop it.
  db.exec("ALTER TABLE listings ADD COLUMN attrs TEXT NOT NULL DEFAULT '{}'");
  db.exec('ALTER TABLE listings ADD COLUMN sold_at TEXT');
  db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000001','x')").run();
  db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦')").run();
  db.prepare("INSERT INTO listings (id,user_id,title,price,category_id,attrs) VALUES (1,1,'إعلان',250,1,'{\"a\":1}')").run();

  runMigrations(db, { check: false });

  const cols = db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name);
  assert.ok(cols.includes('attrs'), 'the ALTER-added column must survive the rebuild');
  assert.ok(cols.includes('sold_at'));
  const row = db.prepare('SELECT price, attrs FROM listings WHERE id=1').get();
  assert.equal(row.price, 250);
  assert.equal(row.attrs, '{"a":1}');
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='listings'").all().map((r) => r.name);
  assert.ok(idx.includes('idx_listings_status_created'), 'indexes must be recreated after the rebuild');
  assert.throws(() => db.prepare("INSERT INTO listings (user_id,title,price,category_id) VALUES (1,'x',-5,1)").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO offers (listing_id,buyer_id,seller_id,amount) VALUES (1,1,1,-1)").run(), /CHECK/);
  // a free listing is still allowed
  db.prepare("INSERT INTO listings (user_id,title,price,category_id) VALUES (1,'مجاني',0,1)").run();
});

test('every money column left refuses a negative number, and a legal zero still goes in', () => {
  const db = appDb;
  db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (9001,'أ','01000009001','x')").run();
  db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (9001,'c9','تصنيف','📦')").run();
  db.prepare("INSERT INTO listings (id,user_id,title,price,category_id) VALUES (9001,9001,'إعلان',250,9001)").run();

  const refuses = (sql) => assert.throws(() => db.prepare(sql).run(), /CHECK/);
  // rent_deposit / rent_min / rent_max on the listing itself
  refuses('UPDATE listings SET rent_deposit=-1 WHERE id=9001');
  refuses('UPDATE listings SET rent_min=-1 WHERE id=9001');
  refuses('UPDATE listings SET rent_max=-1 WHERE id=9001');
  // a range that runs backwards is not a range
  refuses('UPDATE listings SET rent_min=500, rent_max=100 WHERE id=9001');
  // a rental the renter would be paid for
  refuses("INSERT INTO rent_requests (listing_id,renter_id,start_date,periods,total) VALUES (9001,9001,'2026-12-20',1,-50)");
  // a price that never existed
  refuses('INSERT INTO price_history (listing_id,price) VALUES (9001,-10)');
  // a wanted post that offers negative money
  refuses("INSERT INTO wanted_posts (user_id,title,category_id,max_budget) VALUES (9001,'مطلوب',9001,-100)");
  // a message send with a negative cost
  refuses("INSERT INTO message_sends (phone,channel,cost,at) VALUES ('01000009001','whatsapp',-0.6,1000)");

  // the legal values still go in
  db.prepare('UPDATE listings SET rent_deposit=0, rent_min=0, rent_max=0 WHERE id=9001').run();
  db.prepare('UPDATE listings SET rent_deposit=1000, rent_min=300, rent_max=900 WHERE id=9001').run();
  db.prepare("INSERT INTO rent_requests (listing_id,renter_id,start_date,periods,total) VALUES (9001,9001,'2026-12-20',1,0)").run();
  db.prepare('INSERT INTO price_history (listing_id,price) VALUES (9001,0)').run();
  db.prepare("INSERT INTO wanted_posts (user_id,title,category_id,max_budget) VALUES (9001,'مطلوب',9001,0)").run();
  db.prepare("INSERT INTO message_sends (phone,channel,cost,at) VALUES ('01000009001','whatsapp',0,1000)").run();
  // NULL means "not set" and stays allowed
  db.prepare('UPDATE listings SET rent_deposit=NULL, rent_min=NULL, rent_max=NULL WHERE id=9001').run();
  assert.equal(db.prepare('SELECT rent_deposit FROM listings WHERE id=9001').get().rent_deposit, null);
});
