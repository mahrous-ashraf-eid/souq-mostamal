import Database from 'better-sqlite3';
import crypto from 'node:crypto';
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
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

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
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id);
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
CREATE INDEX IF NOT EXISTS idx_rentreq_listing ON rent_requests(listing_id, status);

CREATE INDEX IF NOT EXISTS idx_listings_cat ON listings(category_id, status);
CREATE INDEX IF NOT EXISTS idx_listings_user ON listings(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_offers_listing ON offers(listing_id);
`);

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? row.value : fallback;
}
export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

// listings.risky column (added in M2) — migrate in place if missing
try { db.prepare('SELECT risky FROM listings LIMIT 1').get(); }
catch { db.exec('ALTER TABLE listings ADD COLUMN risky INTEGER DEFAULT 0'); }

// M48 rental columns — migrate in place if missing
try { db.prepare('SELECT listing_type FROM listings LIMIT 1').get(); }
catch {
  db.exec("ALTER TABLE listings ADD COLUMN listing_type TEXT NOT NULL DEFAULT 'sale'");
  db.exec("ALTER TABLE listings ADD COLUMN rent_period TEXT");
  db.exec("ALTER TABLE listings ADD COLUMN rent_min INTEGER");
  db.exec("ALTER TABLE listings ADD COLUMN rent_max INTEGER");
  db.exec("ALTER TABLE listings ADD COLUMN rent_deposit INTEGER");
}

export function notify(userId, kind, title, body = '', link = '') {
  db.prepare('INSERT INTO notifications(user_id,kind,title,body,link) VALUES (?,?,?,?,?)')
    .run(userId, kind, title, body, link);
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

// PIN hashing (scrypt, per-user salt). Format: s1:<salt>:<hash>. Legacy plaintext is upgraded on server start.
// Indexes on hot query columns (M24)
db.exec(`
CREATE INDEX IF NOT EXISTS idx_listings_status ON listings(status);
CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category_id);
CREATE INDEX IF NOT EXISTS idx_listings_user ON listings(user_id);
CREATE INDEX IF NOT EXISTS idx_listings_created ON listings(created_at);
CREATE INDEX IF NOT EXISTS idx_listing_images_listing ON listing_images(listing_id);
CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_buyer ON conversations(buyer_id);
CREATE INDEX IF NOT EXISTS idx_conversations_seller ON conversations(seller_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_search_terms_count ON search_terms(count DESC);
CREATE INDEX IF NOT EXISTS idx_listing_views_time ON listing_views(viewed_at);
`);

// last_seen column (M30): track when each user was last active
try { db.exec("ALTER TABLE rent_requests ADD COLUMN end_reminded INTEGER DEFAULT 0"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
try { db.exec("ALTER TABLE users ADD COLUMN last_seen TEXT"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
try { db.exec("ALTER TABLE users ADD COLUMN hide_activity INTEGER DEFAULT 0"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
// M62: structured per-category specs (JSON) on listings
try { db.exec("ALTER TABLE listings ADD COLUMN attrs TEXT NOT NULL DEFAULT '{}'"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
// M64: per-message risk flag for chat safety warnings
try { db.exec("ALTER TABLE messages ADD COLUMN flagged INTEGER DEFAULT 0"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }

// M63: demo phone verification
try { db.exec("ALTER TABLE users ADD COLUMN verified INTEGER DEFAULT 0"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
try { db.exec("ALTER TABLE users ADD COLUMN verify_code TEXT"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }

// account recovery: one-time recovery code (hashed), SMS-style reset code (hashed, 10 min, 5 tries)
for (const col of ['recovery_hash TEXT', 'reset_hash TEXT', 'reset_expires INTEGER', 'reset_attempts INTEGER DEFAULT 0']) {
  try { db.exec('ALTER TABLE users ADD COLUMN ' + col); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
}

// session tokens are stored only as SHA-256 hashes: a leaked database file cannot be replayed as live sessions
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
{
  const legacy = db.prepare('SELECT token FROM sessions WHERE length(token) <> 64').all();
  const up = db.prepare('UPDATE OR IGNORE sessions SET token=? WHERE token=?');
  for (const r of legacy) up.run(hashToken(r.token), r.token);
  db.prepare("DELETE FROM sessions WHERE created_at < datetime('now','-30 days')").run();
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(8).toString('hex');
  const h = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `s1:${salt}:${h}`;
}
export function verifyPin(pin, stored) {
  if (!stored) return false;
  if (!stored.startsWith('s1:')) return String(pin) === stored; // legacy plaintext (migrated at startup)
  const [, salt, h] = stored.split(':');
  const calc = crypto.scryptSync(String(pin), salt, 32);
  const ref = Buffer.from(h, 'hex');
  return calc.length === ref.length && crypto.timingSafeEqual(calc, ref);
}

export default db;

try { db.exec('ALTER TABLE rent_requests ADD COLUMN rate REAL'); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }
try { db.exec("ALTER TABLE rent_requests ADD COLUMN note TEXT DEFAULT ''"); } catch (e) { if (!String(e).includes('duplicate column')) throw e; }

// Round 5: moderation audit log + account suspension
db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER, detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
)`);
try { db.prepare('SELECT suspended FROM users LIMIT 1').get(); }
catch { db.exec('ALTER TABLE users ADD COLUMN suspended INTEGER DEFAULT 0'); db.exec("ALTER TABLE users ADD COLUMN suspend_reason TEXT DEFAULT ''"); }

// Round 12: stale listing reminder flag
try { db.prepare('SELECT stale_notified FROM listings LIMIT 1').get(); }
catch { db.exec('ALTER TABLE listings ADD COLUMN stale_notified INTEGER DEFAULT 0'); }
