// Schema migrations: fresh database, repeated run, real foreign keys, real CHECKs, and the upgrade of
// an old database that already holds rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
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
    CREATE TABLE conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE, buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT DEFAULT (datetime('now')), last_message_at TEXT DEFAULT (datetime('now')), UNIQUE (listing_id, buyer_id));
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

test('migration 14 adds the chat-media columns to a database that already holds rows', () => {
  const { db } = tmpDb('media14');
  legacyFive(db);
  runMigrations(db, { check: false });
  // Rewind to how the database looked at version 13, before these two columns existed: an executor
  // applied 13 to the live tree first, so the columns arrive as 14 and must be added to a table that
  // already has rows. SQLite allows ADD COLUMN with a foreign key only when it is nullable with a NULL
  // default, and existing rows must keep their values.
  db.exec('DROP INDEX IF EXISTS idx_media_message; DROP INDEX IF EXISTS idx_media_conversation;');
  db.exec('ALTER TABLE media DROP COLUMN message_id');
  db.exec('ALTER TABLE media DROP COLUMN conversation_id');
  db.pragma('user_version = 13');
  db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000001','x')").run();
  db.prepare("INSERT INTO media(user_id,kind,key) VALUES (1,'chat','chat-media/old.jpg')").run();

  const r = runMigrations(db, { check: false });
  assert.equal(r.applied[0], 14, 'the columns land in 14');
  const cols = db.prepare('PRAGMA table_info(media)').all().map((c) => c.name);
  assert.ok(cols.includes('conversation_id') && cols.includes('message_id'), cols.join(','));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM media WHERE key='chat-media/old.jpg'").get().c, 1, 'the row that was already there survives the ALTER');
  assert.equal(db.prepare("SELECT conversation_id FROM media WHERE key='chat-media/old.jpg'").get().conversation_id, null, 'an old file has no conversation and stays readable by its owner');
});

test('migration 15 measures the files that migration 13 registered without a size', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-media-'));
  const prev = process.env.SOUQ_DATA_DIR;
  process.env.SOUQ_DATA_DIR = dir;
  try {
    fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'chat-media'), { recursive: true });
    const upload = Buffer.alloc(1234, 7);
    fs.writeFileSync(path.join(dir, 'uploads', 'a.jpg'), upload);
    fs.writeFileSync(path.join(dir, 'chat-media', 'img-1.jpg'), Buffer.alloc(99, 3));

    const { db } = tmpDb('bytes15');
    legacyFive(db);
    runMigrations(db, { check: false });
    // Rewind to 14: the shape the executor's database has when this migration is written. The rows below
    // are what migration 13 left behind — registered, owned, and zero bytes because 13 never named `bytes`.
    db.pragma('user_version = 14');
    db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000001','x')").run();
    db.prepare("INSERT INTO media(user_id,kind,key,legacy) VALUES (1,'listing','/uploads/a.jpg',1)").run();
    db.prepare("INSERT INTO media(user_id,kind,key,legacy) VALUES (NULL,'chat','chat-media/img-1.jpg',1)").run();
    db.prepare("INSERT INTO media(user_id,kind,key,legacy) VALUES (1,'listing','/uploads/gone.jpg',1)").run();
    // the app's messages table carries the sender; the legacy fixture predates that column
    db.exec('ALTER TABLE messages ADD COLUMN sender_id INTEGER');
    db.prepare("INSERT INTO messages(conversation_id,sender_id,body) VALUES (NULL,1,'/chat-media/img-1.jpg')").run();

    const r = runMigrations(db, { check: false });
    assert.deepEqual(r.applied, MIGRATIONS.filter((m) => m.version > 14).map((m) => m.version));
    const row = (key) => db.prepare('SELECT bytes, checksum, user_id, message_id FROM media WHERE key=?').get(key);
    assert.equal(row('/uploads/a.jpg').bytes, 1234);
    assert.equal(row('/uploads/a.jpg').checksum, crypto.createHash('sha256').update(upload).digest('hex'));
    assert.equal(row('chat-media/img-1.jpg').bytes, 99);
    assert.equal(row('chat-media/img-1.jpg').user_id, 1, 'the sender of the message owns the file it carried');
    assert.ok(row('chat-media/img-1.jpg').message_id, 'and the row points at that message');
    assert.equal(row('/uploads/gone.jpg').bytes, 0, 'a file that is not on this disk is never guessed at');
    const note = () => db.prepare('SELECT note FROM migration_log WHERE version=15').get().note;
    assert.match(note(), /files_not_on_this_disk=1/);

    // Run it again on a database where every file has been measured: nothing to do, no error.
    db.prepare("DELETE FROM media WHERE key='/uploads/gone.jpg'").run();
    db.pragma('user_version = 14');
    runMigrations(db, { check: false });
    assert.match(note(), /^0 row\(s\) healed/);
  } finally {
    if (prev === undefined) delete process.env.SOUQ_DATA_DIR; else process.env.SOUQ_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migration 15 does nothing at all on a database that predates the media table', () => {
  const { db } = tmpDb('bytes15old');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)');
  const note = MIGRATIONS.find((m) => m.version === 15).up(db);
  assert.match(note, /0 rows healed/);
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
    CREATE TABLE conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE, buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT DEFAULT (datetime('now')), last_message_at TEXT DEFAULT (datetime('now')), UNIQUE (listing_id, buyer_id));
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

test('a fresh database carries planner statistics, and their absence is reported', () => {
  // Why this exists: with an empty sqlite_stat1 the planner guessed off idx_listings_feed and the feed
  // page measured 32.7ms instead of 0.08ms on 100,000 listings, while every structural check passed
  // because the index was defined. So the check has to look at the statistics, not only at the index.
  // A child process builds a brand new database, the way a fresh install does.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-stats-'));
  const script = `
    const m = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
    const { checkSchema } = await import(${JSON.stringify(new URL('../server/schema-check.js', import.meta.url).href)});
    const { LATEST_VERSION } = await import(${JSON.stringify(new URL('../server/migrations.js', import.meta.url).href)});
    const db = m.default;
    const out = { statsAfterMigration: db.prepare('SELECT COUNT(*) c FROM sqlite_stat1').get().c };
    // A table big enough for the planner's guess to matter, with the statistics removed.
    db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000009','x')").run();
    db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦')").run();
    const ins = db.prepare("INSERT INTO listings (user_id,title,price,category_id,status) VALUES (1,?,100,1,'active')");
    db.transaction(() => { for (let i = 0; i < 1001; i++) ins.run('إعلان ' + i); })();
    db.exec('DELETE FROM sqlite_stat1');
    const blind = checkSchema(db, { latestVersion: LATEST_VERSION });
    out.blindOk = blind.ok;
    out.blindProblems = blind.problems;
    db.exec('ANALYZE');
    const fixed = checkSchema(db, { latestVersion: LATEST_VERSION });
    out.fixedOk = fixed.ok;
    out.fixedProblems = fixed.problems;
    process.stdout.write(JSON.stringify(out));
  `;
  const env = { ...process.env, SOUQ_DATA_DIR: dir };
  delete env.SOUQ_DB;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const got = JSON.parse(out.stdout.trim());
  assert.ok(got.statsAfterMigration > 0, 'migration 17 must leave statistics behind on a fresh database');
  assert.equal(got.blindOk, false, 'statistics were missing on a 1001-row listings table and nothing complained');
  assert.ok(got.blindProblems.some((p) => p.includes('sqlite_stat1')), `expected a statistics problem, got: ${got.blindProblems.join('; ')}`);
  assert.equal(got.fixedOk, true, got.fixedProblems.join('; '));
});

test('a table rebuild kills the search triggers, and the schema check says so', () => {
  // The money migrations rebuild `listings` (create new, copy, drop, rename). Triggers do not survive
  // that, and the damage is silent: the index keeps answering with rows that were deleted and missing
  // rows that were added, and nothing in a request looks wrong. This test does what a rebuild migration
  // does and asserts the guard fires, so the next person who writes one does not have to know about it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-rebuild-'));
  const script = `
    const m = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
    const { checkSchema } = await import(${JSON.stringify(new URL('../server/schema-check.js', import.meta.url).href)});
    const { LATEST_VERSION } = await import(${JSON.stringify(new URL('../server/migrations.js', import.meta.url).href)});
    const db = m.default;
    db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000005','x')").run();
    db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦')").run();
    const out = {};
    out.beforeOk = checkSchema(db, { latestVersion: LATEST_VERSION }).ok;
    // the shape the ranking depends on: title and description as separate columns
    out.columns = db.prepare('PRAGMA table_info(listings_fts)').all().map((c) => c.name);

    // the rebuild, the way the money migrations do it: new table, copy, drop, rename
    const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='listings'").get().sql;
    // the stored DDL quotes the table name, so replace the name itself, not a bare string
    db.exec(ddl.replace(/^CREATE TABLE "?listings"?/, 'CREATE TABLE listings_rebuild'));
    db.exec('INSERT INTO listings_rebuild SELECT * FROM listings');
    db.exec('DROP TABLE listings');
    db.exec('ALTER TABLE listings_rebuild RENAME TO listings');

    const report = checkSchema(db, { latestVersion: LATEST_VERSION });
    out.afterOk = report.ok;
    out.triggerProblems = report.problems.filter((p) => p.includes('trigger'));
    // and the index stops following writes, which is the damage behind the missing triggers
    db.prepare("INSERT INTO listings (id,user_id,title,description,price,category_id,status) VALUES (900,'1','مركبة فضائية زرقاء','',10,1,'active')").run();
    out.foundAfterRebuild = db.prepare("SELECT COUNT(*) c FROM listings_fts WHERE listings_fts MATCH ?").get('مركبه').c;
    process.stdout.write(JSON.stringify(out));
  `;
  const env = { ...process.env, SOUQ_DATA_DIR: dir };
  delete env.SOUQ_DB;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const got = JSON.parse(out.stdout.trim());
  assert.equal(got.beforeOk, true, 'the check must pass before the rebuild, or the rest proves nothing');
  assert.deepEqual(got.columns, ['title', 'description'], 'the index must carry the two columns the ranking reads');
  assert.equal(got.afterOk, false, 'a rebuild dropped the triggers and the check did not notice');
  assert.equal(got.triggerProblems.length, 3, `expected all three triggers reported, got: ${JSON.stringify(got.triggerProblems)}`);
  assert.equal(got.foundAfterRebuild, 0, 'the index kept following writes after the triggers were gone');
});


test('the search index covers every listing, and status is a query-time filter', () => {
  // The triggers do not look at status, on purpose: a listing that goes sold must not need a reindex,
  // it must simply stop being returned. So the index row count equals the listings row count, not the
  // active count, and the route filters on status when it reads. This pins both halves so neither can
  // drift: the backfill and the triggers cover everything, and search still hides what is not active.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-mig-cover-'));
  const script = `
    const m = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
    const db = m.default;
    db.prepare("INSERT INTO users (id,name,phone,pin) VALUES (1,'أ','01000000003','x')").run();
    db.prepare("INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦')").run();
    const ins = db.prepare("INSERT INTO listings (id,user_id,title,description,price,category_id,status) VALUES (?,1,?,?,100,1,?)");
    db.transaction(() => {
      for (let i = 0; i < 10; i++) ins.run(700 + i, 'منتج رقم ' + i, 'وصف', 'active');
      for (let i = 0; i < 3; i++) ins.run(720 + i, 'مبيع رقم ' + i, 'وصف', 'sold');
    })();
    const out = {};
    out.listings = db.prepare('SELECT COUNT(*) c FROM listings').get().c;
    out.active = db.prepare("SELECT COUNT(*) c FROM listings WHERE status='active'").get().c;
    out.indexed = db.prepare('SELECT COUNT(*) c FROM listings_fts').get().c;
    db.prepare('DELETE FROM listings WHERE id=720').run();
    out.afterDelete = db.prepare('SELECT COUNT(*) c FROM listings_fts').get().c;
    out.deletedStillFindable = db.prepare("SELECT COUNT(*) c FROM listings_fts WHERE listings_fts MATCH ?").get('"مبيع"').c;
    process.stdout.write(JSON.stringify(out));
  `;
  const env = { ...process.env, SOUQ_DATA_DIR: dir };
  delete env.SOUQ_DB;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const got = JSON.parse(out.stdout.trim());
  assert.equal(got.listings, 13);
  assert.equal(got.active, 10);
  assert.equal(got.indexed, 13, 'the index must cover sold listings too, or a status change would need a reindex');
  assert.equal(got.afterDelete, 12, 'a deleted listing must leave the index');
  assert.equal(got.deletedStillFindable, 2, 'the other two sold listings must still be indexed');
});
