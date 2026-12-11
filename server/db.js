import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { publish } from './events.js';
import { queuePush } from './push.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(__dirname, '..');
export const DATA_DIR = process.env.SOUQ_DATA_DIR ? path.resolve(process.env.SOUQ_DATA_DIR) : path.join(ROOT, 'data'); // tests set SOUQ_DATA_DIR so they never write into the real data folder
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const CHAT_MEDIA_DIR = path.join(DATA_DIR, 'chat-media');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(CHAT_MEDIA_DIR, { recursive: true });

const db = new Database(process.env.SOUQ_DB || path.join(DATA_DIR, 'souq.db'));
// Every setting below is written out instead of left to the driver's default. The driver's defaults are
// the same values today, which is exactly the problem: they are invisible here, so a version bump or a
// second connection opened without them would change how the database behaves with nothing to diff.
//   WAL           one writer, many readers, and a commit does not block a page read
//   synchronous   NORMAL is the documented safe pairing with WAL: a power cut can lose the last commit,
//                 it cannot corrupt the file. FULL costs an fsync per commit for nothing extra here.
//   busy_timeout  a second writer (the nightly backup, the retention sweep) waits up to 5 s instead of
//                 failing the request with SQLITE_BUSY
//   cache_size    32 MB of page cache; the default is 2 MB, and the listings table is read on every page
//   temp_store    sorting a feed page spills to memory rather than a temp file
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('cache_size = -32000');
db.pragma('temp_store = MEMORY');

// ---- base shape ----
// These are the tables the app was built on. Anything added to them after the fact is a numbered
// migration in server/migrations.js, not a statement here: a column added in this file would only
// exist on databases that booted this version, with nothing recording which shape a database is in.
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  pin TEXT NOT NULL,
  governorate TEXT DEFAULT '',
  is_admin INTEGER DEFAULT 0,
  deals_completed INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name_ar TEXT NOT NULL,
  icon TEXT NOT NULL,
  sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL,
  negotiable INTEGER DEFAULT 1,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  condition TEXT NOT NULL DEFAULT 'جيد',
  governorate TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active', -- active | sold | hidden | rejected
  featured INTEGER DEFAULT 0,
  views INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  sold_at TEXT
);
CREATE TABLE IF NOT EXISTS listing_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  position INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, listing_id)
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  last_message_at TEXT DEFAULT (datetime('now')),
  UNIQUE (listing_id, buyer_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  read_at TEXT
);
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | declined | countered | withdrawn
  counter_amount REAL,
  note TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  responded_at TEXT
);
CREATE TABLE IF NOT EXISTS ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rater_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ratee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (rater_id, ratee_id, listing_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER REFERENCES listings(id) ON DELETE CASCADE,
  reported_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  -- the ad title at the moment the case was opened: the case is evidence and has to stay readable on
  -- its own, even after the listing row is gone (listing_id is ON DELETE SET NULL)
  listing_title TEXT,
  reason TEXT NOT NULL,
  details TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open', -- open | resolved | dismissed
  created_at TEXT DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS saved_searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  query TEXT NOT NULL DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  read_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  price INTEGER NOT NULL,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS listing_views (
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  viewer_key TEXT NOT NULL,
  viewed_at TEXT NOT NULL,
  PRIMARY KEY (listing_id, viewer_key)
);

CREATE TABLE IF NOT EXISTS search_terms (
  q TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  last_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wanted_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  max_budget REAL DEFAULT 0,
  governorate TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open', -- open | closed
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rent_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  renter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date TEXT NOT NULL,
  periods INTEGER NOT NULL,
  total REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | declined | cancelled
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_rentreq_listing ON rent_requests(listing_id, status);
CREATE INDEX IF NOT EXISTS idx_listings_cat ON listings(category_id, status);
CREATE INDEX IF NOT EXISTS idx_listings_user ON listings(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_offers_listing ON offers(listing_id);
CREATE INDEX IF NOT EXISTS idx_listings_status ON listings(status);
CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category_id);
CREATE INDEX IF NOT EXISTS idx_listings_created ON listings(created_at);
CREATE INDEX IF NOT EXISTS idx_listing_images_listing ON listing_images(listing_id);
CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_buyer ON conversations(buyer_id);
CREATE INDEX IF NOT EXISTS idx_conversations_seller ON conversations(seller_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_search_terms_count ON search_terms(count DESC);
CREATE INDEX IF NOT EXISTS idx_listing_views_time ON listing_views(viewed_at);
`);

// ---- tables added after the first release ----
// A table that did not exist before is safe to create here: `CREATE TABLE IF NOT EXISTS` either builds
// it or does nothing, and there is no older shape of it to reconcile.
db.exec(`CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  messages INTEGER DEFAULT 1,
  offers INTEGER DEFAULT 1,
  search_alerts INTEGER DEFAULT 1,
  listing_updates INTEGER DEFAULT 1
)`);

db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER, detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
)`);

db.exec(`CREATE TABLE IF NOT EXISTS violations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  listing_id INTEGER,
  kind TEXT NOT NULL,
  admin_id INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_violations_user ON violations(user_id, created_at)');

db.exec(`CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  token TEXT NOT NULL,
  app_version TEXT DEFAULT '',
  locale TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  last_seen_at TEXT DEFAULT (datetime('now')),
  revoked_at TEXT
)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_user_token ON devices(user_id, token)');
db.exec('CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id, revoked_at)');

db.exec('CREATE TABLE IF NOT EXISTS login_locks (phone TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)');
db.exec(`CREATE TABLE IF NOT EXISTS login_otps (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`);

db.exec(`CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  family TEXT NOT NULL,
  device_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  rotated_at INTEGER,
  revoked_at INTEGER,
  replaced_by TEXT,
  reused_at INTEGER
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family)');

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}
export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

// Which switch a notification kind answers to. Security and moderation notices are deliberately
// outside the switches: a user who muted "offers" must still hear that their PIN changed.
const NOTIFY_GROUP = {
  message: 'messages', symbolic: 'messages',
  offer: 'offers', deal: 'offers', rent_request: 'offers', rent_end: 'listing_updates',
  saved_search: 'search_alerts', wanted: 'search_alerts', price_drop: 'search_alerts',
  stale: 'listing_updates',
};
export const NOTIFY_GROUPS = ['messages', 'offers', 'search_alerts', 'listing_updates'];
export function notifyGroupEnabled(userId, kind) {
  const g = NOTIFY_GROUP[kind];
  if (!g) return true; // security, moderation, report, info: always delivered
  const row = db.prepare('SELECT * FROM notification_prefs WHERE user_id=?').get(userId);
  return row ? !!row[g] : true; // no row yet = everything on
}
export function notify(userId, kind, title, body = '', link = '') {
  if (!notifyGroupEnabled(userId, kind)) return null;
  const info = db.prepare('INSERT INTO notifications(user_id,kind,title,body,link) VALUES (?,?,?,?,?)')
    .run(userId, kind, title, body, link);
  const row = { id: Number(info.lastInsertRowid), kind, title, body, link, created_at: new Date().toISOString() };
  // the live channel and the push hook are best-effort: a notification is stored first, always
  try { publish(userId, 'notification', row); } catch {}
  try { queuePush(userId, { title, body, data: { kind, link, notification_id: row.id } }); } catch {}
  return row;
}

const SCAM_PATTERNS = [
  'حوّل قبل', 'حول قبل', 'تحويل قبل', 'عربون قبل', 'فodafone cash', 'فودافون كاش قبل',
  'انستاباي قبل', 'instapay قبل', 'وسترن يونيون', 'western union', 'ارسل الفلوس', 'ابعت الفلوس',
];
export function scanScam(text) {
  const t = String(text || '').toLowerCase();
  return SCAM_PATTERNS.some(p => t.includes(p.toLowerCase())) ? 1 : 0;
}

// M64: in-chat risk patterns — advance-payment asks, wallet transfers, OTP phishing, card data.
// Tuned for chat (looser than listing scan): the goal is a warning banner, not a block.
const CHAT_SCAM_PATTERNS = [
  'عربون', 'فودافون كاش', 'vodafone cash', 'انستاباي', 'instapay', 'وسترن يونيون', 'western union',
  'كود التحقق', 'الكود اللي جالك', 'الكود اللي هيوصلك', 'الكود اللي جالك', 'otp',
  'حوّل', 'حولي فلوس', 'حول فلوس', 'ارسلي فلوس', 'ابعت فلوس', 'ابعتيلي فلوس',
  'اضغط على اللينك', 'دوس على اللينك', 'رقم الكارت', 'رقم البطاقة', 'الفيزا', 'cvv', 'paypal', 'باي بال',
];
export function scanChat(text) {
  const t = String(text || '').toLowerCase();
  return CHAT_SCAM_PATTERNS.some(p => t.includes(p.toLowerCase())) ? 1 : 0;
}

// session tokens are stored only as SHA-256 hashes: a leaked database file cannot be replayed as live sessions
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
{
  const legacy = db.prepare('SELECT token FROM sessions WHERE length(token) <> 64').all();
  const up = db.prepare('UPDATE OR IGNORE sessions SET token=? WHERE token=?');
  for (const r of legacy) up.run(hashToken(r.token), r.token);
  db.prepare("DELETE FROM sessions WHERE created_at < datetime('now','-30 days')").run();
}

// scryptSync blocks the event loop for the whole hash (~35ms here), so twelve concurrent sign-ins held
// the process for 116-565ms and /api/health went from 2-7ms to 42-104ms. The async form runs on
// libuv's threadpool instead and never blocks a request that is not waiting for it. The sync versions
// stay for startup work (seeding, legacy migration) where nothing else is being served yet.
// The cost of the hash is a security property, so it is written down instead of inherited: with no
// options, crypto.scrypt uses whatever the Node default is, and "the default" cannot be reviewed,
// cannot be raised on purpose, and can change under us with a runtime upgrade. maxmem is explicit
// because the default is just under 128*N*r and would refuse this parameter set on a future N bump.
export const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
export const SCRYPT_KEYLEN = 32;
// How many scrypt calls this process has made. The login path must cost the same on every branch, and
// the only way to know that without timing a busy machine is to count it here. Read by /api/meta as
// scrypt_calls, gated on SOUQ_TEST_HARNESS the same way boot_id is: production carries nothing.
let scryptCalls = 0;
export const scryptCallCount = () => scryptCalls;
const scryptAsync = (pin, salt) => new Promise((res, rej) => { scryptCalls += 1; crypto.scrypt(String(pin), salt, SCRYPT_KEYLEN, SCRYPT_PARAMS, (e, k) => (e ? rej(e) : res(k))); });
export async function hashPinAsync(pin) {
  const salt = crypto.randomBytes(8).toString('hex');
  const h = (await scryptAsync(pin, salt)).toString('hex');
  return `s1:${salt}:${h}`;
}
export async function verifyPinAsync(pin, stored) {
  if (!stored) return false;
  if (!stored.startsWith('s1:')) return String(pin) === stored; // legacy plaintext (migrated at startup)
  const [, salt, h] = stored.split(':');
  const calc = await scryptAsync(pin, salt);
  const ref = Buffer.from(h, 'hex');
  return calc.length === ref.length && crypto.timingSafeEqual(calc, ref);
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(8).toString('hex');
  scryptCalls += 1;
  const h = crypto.scryptSync(String(pin), salt, SCRYPT_KEYLEN, SCRYPT_PARAMS).toString('hex');
  return `s1:${salt}:${h}`;
}
export function verifyPin(pin, stored) {
  if (!stored) return false;
  if (!stored.startsWith('s1:')) return String(pin) === stored; // legacy plaintext (migrated at startup)
  const [, salt, h] = stored.split(':');
  const calc = crypto.scryptSync(String(pin), salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  const ref = Buffer.from(h, 'hex');
  return calc.length === ref.length && crypto.timingSafeEqual(calc, ref);
}

// ---- numbered, forward-only migrations, then a structural check of the result ----
// Every table above now exists, so this is the point where the schema can be brought up to date and
// verified. A structural problem throws here and stops the server instead of failing a request later.
//
// A run that has work to do takes a snapshot first when SOUQ_BACKUP_DIR is set, and records the path in
// migration_log: the rollback story for a migration is that snapshot, because SQLite cannot undo a
// dropped column and a `down` nobody has ever run is a promise, not a plan.
const migrationsModule = await import('./migrations.js');
const pending = migrationsModule.LATEST_VERSION > migrationsModule.currentVersion(db);
let backupPath = '';
if (pending && process.env.SOUQ_BACKUP_DIR) {
  const { backupTo } = await import('./backup-lib.js');
  try {
    const snapshot = await backupTo(db, process.env.SOUQ_BACKUP_DIR, { keepDays: 30 });
    backupPath = snapshot.file;
  } catch (e) {
    throw new Error(`refusing to migrate without a backup: ${e.message}`);
  }
}
export const MIGRATION_RESULT = migrationsModule.runMigrations(db, {
  backupPath,
  log: (m) => { if (process.env.SOUQ_MIGRATIONS_LOG) console.log(`[db] ${m}`); },
});

export default db;
