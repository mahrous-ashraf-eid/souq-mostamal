import compression from 'compression';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import db, { hashToken, ROOT, UPLOADS_DIR, CHAT_MEDIA_DIR, getSetting, setSetting, notify, scanScam, scanChat, hashPin, verifyPin } from './db.js';
import { seed, GOVERNORATES, CATEGORIES, CONDITIONS } from './seed.js';
import { demoData } from './demo-guard.js';
import { meiliEnabled, searchIds } from './search/meili.js';
import { buildLexicon, expand, asciiDigits, closest } from './search/lexicon.js';
import { saveDataUrlImage, sanitizeDataUrl, sanitizeImageList, uploadRateOk } from './svg.js';

// Test-only escape hatch: SOUQ_TEST_NO_RATELIMIT=1 disables every rate limit below,
// and only when the isolated test harness also set SOUQ_TEST_HARNESS=1 (test/with-server.cjs).
// The flag on its own — for example inherited from the environment on a normal start —
// fails closed: the server refuses to boot rather than run without rate limits.
const RL_ASKED = process.env.SOUQ_TEST_NO_RATELIMIT === '1';
const RL_OFF = RL_ASKED && process.env.SOUQ_TEST_HARNESS === '1';
if (RL_ASKED && !RL_OFF) {
  console.error('REFUSING TO START: SOUQ_TEST_NO_RATELIMIT=1 without the isolated test harness (SOUQ_TEST_HARNESS=1). Rate limits stay ON in normal operation; unset the flag to start the server.');
  process.exit(1);
}
if (RL_OFF) console.warn('WARNING: SOUQ_TEST_NO_RATELIMIT=1 — every rate limit is OFF (isolated test harness only)');
import { CATEGORY_ATTRS, attrsForSlug, validateAttrs } from './attrs.js';

seed();

// v1.0.9: التشغيل الحقيقي بيرفض يقوم على قاعدة فيها بيانات عرض (حسابات 011100000xx أو أدمن 01000000000).
// الوضع التجريبي (من غير NODE_ENV=production) زي ما هو، وSOUQ_ALLOW_DEMO=1 للنسخة التجريبية المتعمدة فقط.
const REAL_RUN = process.env.NODE_ENV === 'production' && process.env.SOUQ_ALLOW_DEMO !== '1';
if (REAL_RUN) {
  try {
    const d = demoData();
    if (d.total > 0) {
      console.error(`مرفوض التشغيل في الوضع الحقيقي: قاعدة البيانات فيها بيانات عرض (${d.users} حساب و${d.listings} إعلان).`);
      console.error('امسح حسابات 011100000xx والأدمن التجريبي 01000000000 وإعلاناتهم، أو ابدأ بقاعدة نضيفة، وبعدين شغّل تاني.');
      process.exit(1);
    }
  } catch (e) {
    console.error('مرفوض التشغيل في الوضع الحقيقي: مش قادر أتأكد من بيانات العرض (' + e.message + ').');
    process.exit(1);
  }
}

const PAGE_SIZE = 24;
const RENT_PERIODS = ['day', 'week', 'month'];
// M74: symbolic-price donation listings (dignity: the receiver pays a token amount, it is not charity)
const DONATE_MAX = 100;
const app = express();
app.disable('x-powered-by');
app.use(compression());
// SOUQ_TRUST_PROXY=1 behind one reverse proxy, so req.ip is the real client. A number is a hop count; Express treats the STRING "1" as an
// address list, which silently never trusted the proxy header. Numbers become real numbers, 'true' is refused (it trusts spoofed headers).
{ const tp = process.env.SOUQ_TRUST_PROXY; app.set('trust proxy', tp && /^\d+$/.test(tp) ? Number(tp) : tp && tp !== 'true' ? tp : false); }
app.disable('x-powered-by');
// Body size: small by default (an anonymous 20 MB JSON body is a cheap way to eat memory); only listing create/edit carry photos.
const jsonSmall = express.json({ limit: '200kb' }), jsonBig = express.json({ limit: '20mb' });
app.use((req, res, next) => ((req.method === 'POST' && req.path === '/api/listings') || (req.method === 'PUT' && /^\/api\/listings\/\d+$/.test(req.path)) ? jsonBig : jsonSmall)(req, res, next));
// Strip bidi-override and zero-width characters from every string a client sends (name/title spoofing).
const SPOOF_RE = /[\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\u0000]/g;
function stripSpoof(v, d = 0) {
  if (typeof v === 'string') return v.replace(SPOOF_RE, '');
  if (d > 8 || v === null || typeof v !== 'object') return v;
  for (const k of Object.keys(v)) v[k] = stripSpoof(v[k], d + 1);
  return v;
}
app.use((req, res, next) => { if (req.body && typeof req.body === 'object') stripSpoof(req.body); next(); });

// security headers on every response
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.path.startsWith('/uploads')) {
    // user-uploaded files: no scripts, ever (defends stored XSS via crafted files)
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  } else if (!req.path.startsWith('/api')) {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'");
  }
  next();
});

// one-time migration: hash any legacy plaintext PINs
{
  const legacy = db.prepare("SELECT id, pin FROM users WHERE pin NOT LIKE 's1:%'").all();
  for (const u of legacy) db.prepare('UPDATE users SET pin=? WHERE id=?').run(hashPin(u.pin), u.id);
}

const PORT = process.env.PORT || 3700;

// ---------- helpers ----------
const now = () => new Date().toISOString();
const cairoDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offsetDays * 864e5)); // يوم القاهرة (صيفي/شتوي)
// v1.0.8: تجميع الأيام والساعات بتوقيت القاهرة (الداتا متخزنة UTC). بيرجّع {day:'YYYY-MM-DD', w: يوم الأسبوع 0=الأحد, h: الساعة}
const _cairoDT = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
const _wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const cairoParts = (ts) => {
  const t = String(ts || ''); const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(t) ? t : t.replace(' ', 'T') + 'Z');
  if (isNaN(d)) return null;
  const o = {}; for (const p of _cairoDT.formatToParts(d)) o[p.type] = p.value;
  return { day: o.year + '-' + o.month + '-' + o.day, w: _wd[o.weekday], h: parseInt(o.hour, 10) };
};

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > datetime('now','-30 days')").get(hashToken(token));
  if (!row) return res.status(401).json({ error: 'unauthorized' });
  if (row.suspended && req.method !== 'GET') return res.status(403).json({ error: 'account_suspended', reason: row.suspend_reason || '' });
  touchLastSeen(row);
  req.user = row;
  next();
}
function audit(adminId, action, type, id, detail = '') {
  db.prepare('INSERT INTO audit_log (admin_id,action,target_type,target_id,detail) VALUES (?,?,?,?,?)').run(adminId, action, type, id, String(detail).slice(0, 300));
}
function adminOnly(req, res, next) {
  if (!req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  next();
}

function listingImages(id) {
  return db.prepare('SELECT filename FROM listing_images WHERE listing_id=? ORDER BY position').all(id).map(r => `/uploads/${r.filename}`);
}

function sellerSummary(userId) {
  const u = db.prepare('SELECT id,name,governorate,created_at,deals_completed,last_seen,hide_activity,verified FROM users WHERE id=?').get(userId);
  if (!u) return null;
  const agg = db.prepare('SELECT COUNT(*) c, AVG(stars) a FROM ratings WHERE ratee_id=?').get(userId);
  const active = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND status='active'").get(userId).c;
  const avg = agg.a ? Math.round(agg.a * 10) / 10 : null;
  // average minutes between a buyer's first message and the seller's first reply (last 20 conversations)
  const resp = db.prepare(`
    SELECT AVG(m) AS avg_min, COUNT(*) n FROM (
      SELECT (julianday((
          SELECT MIN(m2.created_at) FROM messages m2
          WHERE m2.conversation_id=c.id AND m2.sender_id=c.seller_id
            AND m2.id > (SELECT MIN(m3.id) FROM messages m3 WHERE m3.conversation_id=c.id AND m3.sender_id=c.buyer_id)
        )) - julianday((
          SELECT MIN(m4.created_at) FROM messages m4 WHERE m4.conversation_id=c.id AND m4.sender_id=c.buyer_id
        ))) * 1440.0 AS m
      FROM conversations c WHERE c.seller_id=?
      ORDER BY c.id DESC LIMIT 20
    ) WHERE m IS NOT NULL AND m >= 0`).get(userId);
  const response_mins = resp && resp.n > 0 ? Math.round(resp.avg_min) : null;
  return {
    response_mins,
    response_bucket: response_mins === null ? null : response_mins < 60 ? 'fast' : response_mins < 1440 ? 'hours' : 'slow',
    id: u.id, name: u.name, governorate: u.governorate,
    member_since: u.created_at, deals_completed: u.deals_completed,
    // bucketed activity, never a precise timestamp, and omitted when the user hides it
    activity: u.hide_activity || !u.last_seen ? null
      : (Date.now() - new Date(u.last_seen.replace(' ', 'T') + 'Z').getTime()) < 10 * 60 * 1000 ? 'online'
      : (Date.now() - new Date(u.last_seen.replace(' ', 'T') + 'Z').getTime()) < 24 * 3600 * 1000 ? 'today'
      : (Date.now() - new Date(u.last_seen.replace(' ', 'T') + 'Z').getTime()) < 7 * 86400 * 1000 ? 'week' : 'older',
    rating_avg: avg, rating_count: agg.c, active_listings: active,
    trusted: avg !== null && avg >= 4.5 && agg.c >= 2 && u.deals_completed >= 3,
    verified: !!u.verified,
  };
}

function priceIndex(listing) {
  // Fair-price index: compare to average of other active listings in the same category.
  if (!listing.price || listing.price <= 0) return null;
  const row = db.prepare("SELECT AVG(price) a, COUNT(*) c FROM listings WHERE category_id=? AND status='active' AND price>0 AND id!=?").get(listing.category_id, listing.id);
  if (!row.a || row.c < 2) return null;
  const ratio = listing.price / row.a;
  let label, tone;
  if (ratio <= 0.85) { label = 'سعر ممتاز'; tone = 'good'; }
  else if (ratio <= 1.15) { label = 'سعر عادل'; tone = 'fair'; }
  else { label = 'أعلى من المعتاد'; tone = 'high'; }
  return { ratio: Math.round(ratio * 100) / 100, avg: Math.round(row.a), label, tone };
}

function listingCard(l, userId = null) {
  return {
    id: l.id, title: l.title, price: l.price, negotiable: !!l.negotiable,
    listing_type: l.listing_type || 'sale', rent_period: l.rent_period || null,
    condition: l.condition, governorate: l.governorate, city: l.city,
    status: l.status, featured: !!l.featured, views: l.views, risky: !!l.risky,
    category_id: l.category_id, created_at: l.created_at,
    image: (db.prepare('SELECT filename FROM listing_images WHERE listing_id=? ORDER BY position LIMIT 1').get(l.id) || {}).filename
      ? `/uploads/${db.prepare('SELECT filename FROM listing_images WHERE listing_id=? ORDER BY position LIMIT 1').get(l.id).filename}` : null,
    is_favorite: userId ? !!db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(userId, l.id) : false,
  };
}

function optionalUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  const u = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > datetime('now','-30 days')").get(hashToken(token)) || null;
  if (u) touchLastSeen(u);
  return u;
}
function touchLastSeen(u) {
  // write at most once a minute per user
  if (!u.last_seen || u.last_seen < new Date(Date.now() - 60000).toISOString().slice(0, 19).replace('T', ' ')) {
    db.prepare("UPDATE users SET last_seen=datetime('now') WHERE id=?").run(u.id);
  }
}

// ---------- auth (demo) ----------
const signupHits = new Map();
setInterval(() => signupHits.clear(), 3600000).unref();
// housekeeping: expired sessions (older than the 30-day limit) and one-off search terms older than 30 days are removed once a day, so the tables do not grow forever
export function housekeeping() {
  const s = db.prepare("DELETE FROM sessions WHERE created_at < datetime('now','-30 days')").run().changes;
  const t = db.prepare("DELETE FROM search_terms WHERE count <= 1 AND last_at < datetime('now','-30 days')").run().changes;
  return { sessions: s, terms: t };
}
setTimeout(() => { try { housekeeping(); } catch { } }, Number(process.env.SOUQ_HOUSEKEEP_FIRST_MS) || 60000).unref(); setInterval(() => { try { housekeeping(); } catch { } }, 24 * 3600 * 1000).unref();
app.post('/api/auth/register', (req, res) => {
  // sign-up spam: at most SOUQ_SIGNUP_LIMIT (default 8) new accounts per address per hour
  const hits = (signupHits.get(req.ip) || 0) + 1; signupHits.set(req.ip, hits);
  if (!RL_OFF && hits > (Number(process.env.SOUQ_SIGNUP_LIMIT) || 8)) return res.status(429).json({ error: 'too many sign-ups from this connection, try later' });
  const { name, phone, pin, governorate } = req.body || {};
  if (!name || !phone || !pin) return res.status(400).json({ error: 'name, phone and pin are required' });
  if (typeof name !== 'string' || typeof phone !== 'string' || typeof pin !== 'string') return res.status(400).json({ error: 'name, phone and pin must be text' });
  const cleanName = String(name).trim();
  if (cleanName.length < 2 || cleanName.length > 60) return res.status(400).json({ error: 'name must be 2-60 characters' });
  if (!/^\d{11}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'pin must be 6 digits' });
  if (/^(\d)\1{5}$/.test(pin) || pin === '123456' || pin === '654321') return res.status(400).json({ error: 'pin too easy to guess' });
  if (governorate && !GOVERNORATES.includes(governorate)) return res.status(400).json({ error: 'unknown governorate' });
  try {
    const id = db.prepare('INSERT INTO users(name,phone,pin,governorate) VALUES (?,?,?,?)').run(cleanName.slice(0, 60), phone, hashPin(pin), governorate || '').lastInsertRowid;
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id) VALUES (?,?)').run(hashToken(token), id);
    const recovery_code = newRecoveryCode();
    db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(hashPin(normRC(recovery_code)), id);
    res.status(201).json({ token, user: sellerSummary(id), recovery_code });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'phone already registered' });
    throw e;
  }
});

// login brute-force protection: 5 failed attempts per phone+IP per minute
const loginFails = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of loginFails) if (v.reset < t) loginFails.delete(k); }, 60000).unref();

// per-phone lockout (any IP): 10 wrong PINs in 15 minutes locks that phone for 15 minutes
// Stored in the database so a restart does not wipe the lockout (a plain Map reset on every restart).
db.exec('CREATE TABLE IF NOT EXISTS login_locks (phone TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)');
const phoneFails = {
  get(phone) { const r = db.prepare('SELECT count, reset_at AS reset FROM login_locks WHERE phone=?').get(phone); return r && r.reset > Date.now() ? r : undefined; },
  set(phone, v) { db.prepare('INSERT INTO login_locks(phone,count,reset_at) VALUES (?,?,?) ON CONFLICT(phone) DO UPDATE SET count=excluded.count, reset_at=excluded.reset_at').run(phone, v.count, v.reset); },
  delete(phone) { db.prepare('DELETE FROM login_locks WHERE phone=?').run(phone); },
};
setInterval(() => { try { db.prepare('DELETE FROM login_locks WHERE reset_at < ?').run(Date.now()); } catch { } }, 60000).unref();

const DUMMY_PIN_HASH = hashPin('000000');
app.post('/api/auth/login', (req, res) => {
  const { phone, pin } = req.body || {};
  if (typeof phone !== 'string' || typeof pin !== 'string') return res.status(400).json({ error: 'phone and pin must be text' });
  const pf = phoneFails.get(phone);
  if (!RL_OFF && pf && pf.count >= 10 && pf.reset > Date.now()) return res.status(429).json({ error: 'account temporarily locked, try again later' });
  const key = `${phone}|${req.ip}`;
  const rec = loginFails.get(key);
  if (!RL_OFF && rec && rec.count >= 5 && rec.reset > Date.now()) {
    return res.status(429).json({ error: 'too many attempts, try again in a minute' });
  }
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone || '');
  // unknown phone: still burn one scrypt so the response time does not reveal which phones are registered
  if (!u) verifyPin(pin, DUMMY_PIN_HASH);
  if (!u || !verifyPin(pin, u.pin)) {
    const r = loginFails.get(key) || { count: 0, reset: Date.now() + 60000 };
    r.count += 1;
    loginFails.set(key, r);
    if (u) { const q = phoneFails.get(phone) || { count: 0, reset: Date.now() + 15 * 60000 }; q.count += 1; if (q.count >= 10) q.reset = Date.now() + 15 * 60000; phoneFails.set(phone, q); }
    return res.status(401).json({ error: 'wrong phone or pin' });
  }
  loginFails.delete(key); phoneFails.delete(phone);
  if (!u.pin.startsWith('s1:')) db.prepare('UPDATE users SET pin=? WHERE id=?').run(hashPin(pin), u.id);
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id) VALUES (?,?)').run(hashToken(token), u.id);
  res.json({ token, user: { ...sellerSummary(u.id), is_admin: !!u.is_admin } });
});

// optional daily backup while the server runs: SOUQ_AUTO_BACKUP=1 (keeps 14, in data/backups)
if (process.env.SOUQ_AUTO_BACKUP === '1') {
  const go = () => import('../scripts/backup.mjs').then(m => m.runBackup()).then(r => console.log('[backup] ok', r.dir)).catch(e => console.error('[backup] FAILED', e.message));
  setTimeout(go, 30000).unref(); setInterval(go, 24 * 3600 * 1000).unref();
}

// ---------- account recovery (forgot PIN / lost phone) ----------
// Two routes, both end with a new 6-digit PIN and every old session signed out:
//  1) reset code sent to the phone. Demo: the code is returned to the screen (SOUQ_DEMO_CODES=0 turns that off;
//     production must plug an SMS provider into sendResetCode). Same answer for known and unknown phones.
//  2) recovery code: shown once to the user, stored hashed, works without the phone.
// Admin accounts can only recover with a recovery code (never the on-screen/SMS code).
const RC_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newRecoveryCode() { let s = ''; for (let i = 0; i < 12; i++) s += RC_ALPHABET[crypto.randomInt(RC_ALPHABET.length)]; return s.replace(/(.{4})(?=.)/g, '$1-'); }
const normRC = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const demoCodes = () => process.env.SOUQ_DEMO_CODES !== '0' && process.env.NODE_ENV !== 'production';
function sendResetCode(/* phone, code */) { /* SMS provider goes here; none configured in the demo */ }
const recoverFails = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of recoverFails) if (v.reset < t) recoverFails.delete(k); }, 60000).unref();
function recoverThrottle(req, phone, kind) {
  // start: 5 per phone / 20 per IP per 15 min. confirm: 12 per phone / 40 per IP per 15 min
  const lim = kind === 'start' ? [20, 5] : [40, 12];
  for (const [key, max] of [[`${kind}|ip|${req.ip}`, lim[0]], [`${kind}|ph|${phone}`, lim[1]]]) {
    const r = recoverFails.get(key) || { count: 0, reset: Date.now() + 15 * 60000 };
    r.count += 1; recoverFails.set(key, r);
    if (r.count > max) return false;
  }
  return true;
}
function pinProblem(pin) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return 'pin must be 6 digits';
  if (/^(\d)\1{5}$/.test(pin) || pin === '123456' || pin === '654321') return 'pin too easy to guess';
  return null;
}
function finishPinReset(userId, pin) {
  db.prepare('UPDATE users SET pin=?, reset_hash=NULL, reset_expires=NULL, reset_attempts=0 WHERE id=?').run(hashPin(pin), userId);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
  notify(userId, 'security', 'تم تغيير الرقم السري', 'لو مش إنت اللي غيّرته، استخدم كود الاسترجاع فورًا أو كلّم الدعم.');
}
app.post('/api/auth/recover/start', (req, res) => {
  const phone = req.body?.phone;
  if (typeof phone !== 'string' || !/^\d{11}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  if (!RL_OFF && !recoverThrottle(req, phone, 'start')) return res.status(429).json({ error: 'too many attempts, try again later' });
  const code = String(crypto.randomInt(100000, 1000000));
  const u = db.prepare('SELECT id,is_admin FROM users WHERE phone=?').get(phone);
  let sent = false;
  if (u && !u.is_admin) {
    db.prepare('UPDATE users SET reset_hash=?, reset_expires=?, reset_attempts=0 WHERE id=?').run(hashPin(code), Date.now() + 10 * 60000, u.id);
    sendResetCode(phone, code); sent = true;
  }
  // identical shape for every phone, so the answer never reveals whether an account exists
  res.json({ ok: true, expires_in_minutes: 10, ...(demoCodes() ? { demo: true, demo_code: code } : {}) });
});
app.post('/api/auth/recover/confirm', (req, res) => {
  const { phone, code, recovery_code, new_pin } = req.body || {};
  if (typeof phone !== 'string' || !/^\d{11}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  const bad = pinProblem(new_pin); if (bad) return res.status(400).json({ error: bad });
  if (!RL_OFF && !recoverThrottle(req, phone, 'confirm')) return res.status(429).json({ error: 'too many attempts, try again later' });
  const fail = () => res.status(400).json({ error: 'wrong or expired code' });
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  if (recovery_code !== undefined) {
    const rc = normRC(recovery_code);
    // always do one scrypt so timing is the same for unknown phones
    const ok = rc.length === 12 && verifyPin(rc, u?.recovery_hash || hashPin('x'));
    if (!u || !u.recovery_hash || !ok) return fail();
    finishPinReset(u.id, new_pin);
    const next = newRecoveryCode(); // the used code is dead; a fresh one is shown once
    db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(hashPin(normRC(next)), u.id);
    return res.json({ ok: true, new_recovery_code: next });
  }
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return fail();
  if (!u || u.is_admin || !u.reset_hash || !u.reset_expires || u.reset_expires < Date.now()) { verifyPin(code, hashPin('x')); return fail(); }
  if (!RL_OFF && (u.reset_attempts || 0) >= 5) return res.status(429).json({ error: 'too many attempts, ask for a new code' });
  if (!verifyPin(code, u.reset_hash)) { db.prepare('UPDATE users SET reset_attempts=reset_attempts+1 WHERE id=?').run(u.id); return fail(); }
  finishPinReset(u.id, new_pin);
  res.json({ ok: true });
});
app.post('/api/me/recovery-code', auth, (req, res) => {
  const pin = req.body?.pin;
  if (typeof pin !== 'string' || !verifyPin(pin, req.user.pin)) return res.status(403).json({ error: 'wrong pin' });
  const rc = newRecoveryCode();
  db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(hashPin(normRC(rc)), req.user.id);
  res.json({ recovery_code: rc, note: 'shown once, keep it somewhere safe' });
});
// Own-data export (JSON). Never includes PIN, recovery or reset hashes, or other people's private data.
app.get('/api/me/export', auth, (req, res) => {
  const id = req.user.id;
  const u = db.prepare('SELECT id,name,phone,governorate,verified,deals_completed,created_at FROM users WHERE id=?').get(id);
  const all = (sql) => db.prepare(sql).all(id);
  const data = {
    exported_at: new Date().toISOString(), profile: u,
    listings: all('SELECT id,title,description,price,status,governorate,views,created_at FROM listings WHERE user_id=?'),
    favorites: all('SELECT listing_id,created_at FROM favorites WHERE user_id=?'),
    saved_searches: all('SELECT label,created_at FROM saved_searches WHERE user_id=?'),
    messages_sent: all('SELECT conversation_id,body,created_at FROM messages WHERE sender_id=?'),
    ratings_given: all('SELECT ratee_id,stars,created_at FROM ratings WHERE rater_id=?'),
    ratings_received: all('SELECT stars,created_at FROM ratings WHERE ratee_id=?'),
  };
  res.set('Content-Disposition', 'attachment; filename="souq-my-data.json"').json(data);
});

// Account deletion = anonymise. Needs the PIN. Listings are hidden, sessions/favourites/searches/notifications removed,
// name and phone replaced. Messages and ratings stay (other people's history) under the anonymous name. Admins cannot self-delete.
app.post('/api/me/delete', auth, (req, res) => {
  const { pin } = req.body || {};
  if (req.user.is_admin) return res.status(400).json({ error: 'admin account cannot be deleted here' });
  const q = phoneFails.get(req.user.phone) || { count: 0, reset: Date.now() + 15 * 60000 };
  if (!RL_OFF && q.count >= 5 && Date.now() < q.reset) return res.status(429).json({ error: 'too many attempts' });
  if (typeof pin !== 'string' || !verifyPin(pin, req.user.pin)) { q.count += 1; phoneFails.set(req.user.phone, q); return res.status(403).json({ error: 'wrong pin' }); }
  const id = req.user.id;
  db.transaction(() => {
    db.prepare("UPDATE listings SET status='hidden' WHERE user_id=? AND status IN ('active','pending')").run(id);
    for (const t of ['sessions', 'favorites', 'saved_searches', 'notifications']) db.prepare(`DELETE FROM ${t} WHERE user_id=?`).run(id);
    db.prepare("UPDATE users SET name='حساب محذوف', phone=?, pin='x', governorate='', recovery_hash=NULL, reset_hash=NULL, reset_expires=NULL, verified=0 WHERE id=?").run('deleted-' + id, id);
  })();
  res.json({ ok: true });
});

app.post('/api/me/pin', auth, (req, res) => {
  const { old_pin, new_pin } = req.body || {};
  if (typeof old_pin !== 'string' || !verifyPin(old_pin, req.user.pin)) {
    const q = phoneFails.get(req.user.phone) || { count: 0, reset: Date.now() + 15 * 60000 }; q.count += 1; phoneFails.set(req.user.phone, q);
    return res.status(403).json({ error: 'wrong pin' });
  }
  const bad = pinProblem(new_pin); if (bad) return res.status(400).json({ error: bad });
  const keep = (req.headers.authorization || '').slice(7);
  db.prepare('UPDATE users SET pin=? WHERE id=?').run(hashPin(new_pin), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(req.user.id, hashToken(keep));
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json({ ...sellerSummary(req.user.id), is_admin: !!req.user.is_admin, hide_activity: !!req.user.hide_activity }));

app.put('/api/me', auth, (req, res) => {
  const { hide_activity } = req.body || {};
  if (typeof hide_activity !== 'boolean') return res.status(400).json({ error: 'hide_activity boolean required' });
  db.prepare('UPDATE users SET hide_activity=? WHERE id=?').run(hide_activity ? 1 : 0, req.user.id);
  res.json({ ok: true, hide_activity });
});
app.post('/api/auth/logout', auth, (req, res) => {
  const h = req.headers.authorization || '';
  db.prepare('DELETE FROM sessions WHERE token=?').run(hashToken(h.slice(7)));
  res.json({ ok: true });
});

// ---------- M63 demo phone verification ----------
// Real version: code goes out by SMS. Demo: the code is returned to the screen and clearly
// labeled demo. The flow (code entry, wrong-code handling, attempt limits, badge) is real.
const verifyFails = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of verifyFails) if (v.reset < t) verifyFails.delete(k); }, 60000).unref();
app.post('/api/me/verify/start', auth, (req, res) => {
  if (req.user.verified) return res.status(409).json({ error: 'already verified' });
  const code = String(crypto.randomInt(1000, 10000));
  db.prepare('UPDATE users SET verify_code=? WHERE id=?').run(code, req.user.id);
  res.json({ ok: true, demo: true, demo_code: code });
});
app.post('/api/me/verify/confirm', auth, (req, res) => {
  if (req.user.verified) return res.status(409).json({ error: 'already verified' });
  const rec = verifyFails.get(req.user.id) || { count: 0, reset: Date.now() + 60000 };
  if (!RL_OFF && rec.count >= 5 && rec.reset > Date.now()) return res.status(429).json({ error: 'too many attempts, try again in a minute' });
  const row = db.prepare('SELECT verify_code FROM users WHERE id=?').get(req.user.id);
  const code = String(req.body?.code || '');
  if (!row?.verify_code || !/^\d{4}$/.test(code) || code !== row.verify_code) {
    rec.count += 1; verifyFails.set(req.user.id, rec);
    return res.status(400).json({ error: 'wrong code' });
  }
  verifyFails.delete(req.user.id);
  db.prepare('UPDATE users SET verified=1, verify_code=NULL WHERE id=?').run(req.user.id);
  res.json({ ok: true, verified: true });
});

// ---------- meta ----------
app.get('/api/meta/price-hint', (req, res) => {
  const cat = Number(req.query.category_id);
  if (!cat) return res.status(400).json({ error: 'category_id required' });
  const gov = String(req.query.governorate || '').trim();
  const scope = gov ? "category_id=? AND governorate=? AND status='active' AND price>0" : "category_id=? AND status='active' AND price>0";
  const params = gov ? [cat, gov] : [cat];
  const r = db.prepare(`SELECT COUNT(*) c, AVG(price) avg, MIN(price) min, MAX(price) max FROM listings WHERE ${scope}`).get(...params);
  const all = db.prepare("SELECT COUNT(*) c, AVG(price) avg FROM listings WHERE category_id=? AND status='active' AND price>0").get(cat);
  res.json({ count: r.c, avg: r.c ? Math.round(r.avg) : null, min: r.min, max: r.max, fallback_avg: all.c ? Math.round(all.avg) : null, fallback_count: all.c });
});

app.get('/api/meta/price-guide', (req, res) => {
  const rows = db.prepare(`
    SELECT c.id, c.name_ar, c.icon, COUNT(l.id) count, AVG(l.price) avg, MIN(l.price) min, MAX(l.price) max
    FROM categories c LEFT JOIN listings l ON l.category_id=c.id AND l.status='active' AND l.price>0
    GROUP BY c.id ORDER BY count DESC, c.sort ASC`).all();
  res.json({ guide: rows.map(r => ({ category_id: r.id, name_ar: r.name_ar, icon: r.icon, count: r.count, avg: r.count ? Math.round(r.avg) : null, min: r.min, max: r.max })) });
});

// M52 safe-meetup suggestions: well-known crowded public spots per governorate.
// Named spots only where confidence is high; other governorates get honest generic suggestions (generic flag).
const MEETUP_SPOTS = {
  'القاهرة': ['محطة مترو السادات — وسط البلد', 'سيتي ستارز — مدينة نصر', 'كايرو فيستيفال سيتي — التجمع الخامس', 'محطة رمسيس'],
  'الجيزة': ['محطة مترو الجيزة', 'مول العرب — 6 أكتوبر', 'هايبر وان — الشيخ زايد'],
  'الإسكندرية': ['سان ستيفانو جراند بلازا', 'محطة قطار سيدي جابر', 'جرين بلازا — سموحة'],
  'القليوبية': ['محطة مترو شبرا الخيمة', 'محطة قطار بنها'],
  'الدقهلية': ['محطة قطار المنصورة', 'كورنيش النيل — المنصورة'],
  'الشرقية': ['محطة قطار الزقازيق'],
  'الغربية': ['محطة قطار طنطا', 'ميدان المحطة — المحلة الكبرى'],
  'المنوفية': ['محطة قطار شبين الكوم'],
  'البحيرة': ['محطة قطار دمنهور'],
  'الإسماعيلية': ['محطة قطار الإسماعيلية'],
  'بني سويف': ['محطة قطار بني سويف'],
  'المنيا': ['محطة قطار المنيا'],
  'أسيوط': ['محطة قطار أسيوط'],
  'سوهاج': ['محطة قطار سوهاج'],
  'قنا': ['محطة قطار قنا'],
  'الأقصر': ['محطة قطار الأقصر'],
  'أسوان': ['محطة قطار أسوان'],
};
const MEETUP_GENERIC = ['مكان عام مزدحم في وسط المدينة', 'مول أو محطة رئيسية معروفة', 'أمام قسم الشرطة لو الحاجة غالية'];

// M56 near-duplicate detection: Jaccard similarity over normalized title token sets.
// Warns a seller when one of their own ACTIVE listings looks like the draft they're typing.
app.get('/api/my/dupe-check', auth, (req, res) => {
  const nq = normAr(req.query.title);
  if (!nq || nq.length < 4) return res.json({ dupes: [] });
  const toks = new Set(nq.split(' ').filter(w => w.length >= 2 && !AR_STOP.has(w)));
  if (!toks.size) return res.json({ dupes: [] });
  const mine = db.prepare("SELECT id, title FROM listings WHERE user_id=? AND status='active'").all(req.user.id);
  const dupes = [];
  for (const l of mine) {
    const other = new Set(normAr(l.title).split(' ').filter(w => w.length >= 2 && !AR_STOP.has(w)));
    if (!other.size) continue;
    let inter = 0;
    for (const w of toks) if (other.has(w)) inter++;
    const union = toks.size + other.size - inter;
    const sim = union ? inter / union : 0;
    if (sim >= 0.6) dupes.push({ id: l.id, title: l.title, similarity: Math.round(sim * 100) });
  }
  dupes.sort((a, b) => b.similarity - a.similarity);
  res.json({ dupes: dupes.slice(0, 3) });
});

app.get('/api/meta/meetup-spots', (req, res) => {
  const gov = String(req.query.governorate || '').trim();
  if (!gov || !GOVERNORATES.includes(gov)) return res.status(400).json({ error: 'governorate' });
  const named = MEETUP_SPOTS[gov];
  res.json({ governorate: gov, spots: named || MEETUP_GENERIC, generic: !named });
});

// M51 smart posting assistant: guess category + similar-listing price stats from a draft title.
// Arabic normalization is applied on both sides (typed title via normAr, stored titles via SQL REPLACE chain)
// so آيفون/ايفون and ثلاجة/تلاجة match. Demo-scale table scans are fine; for scale, add a normalized_title column.
const AR_STOP = new Set(['للبيع','للايجار','للايجار','مستعمل','مستعمله','جديد','جديده','بحاله','حاله','الزيرو','زيرو','بدون','كاش','تقسيط','فقط','مع','في','فى','من','علي','الي','او','و','بسعر','اصلي','اصليه','نضيف','نضيفه']);
function normAr(s) {
  return String(s || '').toLowerCase()
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')   // أإآ -> ا
    .replace(/\u0629/g, '\u0647')                   // ة -> ه
    .replace(/\u0649/g, '\u064A')                   // ى -> ي
    .replace(/[\u064B-\u0652\u0640]/g, '')          // تشكيل + تطويل
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}
const CATEGORY_KEYWORDS = [
  [8, ['عربيه اطفال','سرير اطفال','ملابس اطفال','عجل اطفال','ليجو','lego','عروسه','بيبي','مشايه اطفال','حفاضات','لعبه','العاب','العاب اطفال']],
  [5, ['موتوسيكل','موتسيكل','فيسبا','vespa','عربيه','عربيات','سياره','سيارات','فيرنا','verna','لانوس','هيونداي','hyundai','نيسان','nissan','كيا','kia','تويوتا','toyota','مرسيدس','mercedes','bmw','شيفروليه','سكودا','رينو','بيجو','فيات','سوزوكي','اوبل','ميتسوبيشي']],
  [1, ['موبايل','موبايلات','تليفون محمول','ايفون','iphone','سامسونج','samsung','جالاكسي','شاومي','xiaomi','اوبو','oppo','ريلمي','realme','هواوي','huawei','انفنكس','infinix','تابلت','ايباد','ipad','سماعه بلوتوث','ايربودز','airpods','ساعه ذكيه','شاحن موبايل','جراب','redmi','نوت']],
  [3, ['غساله','ثلاجه','تلاجه','بوتاجاز','ميكروويف','فرن كهربا','تكييف','مكيف','مكيفات','سخان','مكنسه','ديب فريزر','فريزر','خلاط','مروحه','مراوح','شفاط','مكواه','دفايه','بوتجاز']],
  [2, ['لابتوب','لاب توب','laptop','كمبيوتر','كومبيوتر','بلايستيشن','playstation','ps5','ps4','ps3','اكس بوكس','xbox','شاشه','تلفزيون','تليفزيون','تلفاز','رسيفر','كاميرا','camera','كانون','canon','نيكون','nikon','طابعه','برنتر','راوتر','مودم','بروجيكتور','ماك بوك','macbook','dell','لينوفو','lenovo','pc جيمنج']],
  [4, ['انتريه','صالون','ركنه','كنبه','كنب','سرير','دولاب','ترابيزه','طاوله','كرسي','كراسي','مكتب','سفره','نيش','مكتبه','كومودينو','مرايه','ستائر','مرتبه']],
  [6, ['شقه','شقق','فيلا','عقار','محل','ارض','دوبلكس','روف','استوديو','شاليه','مخزن','مزرعه','تاون هاوس','عياده']],
  [7, ['جزمه','جزم','حذاء','احذيه','شنطه','شنط','ملابس','تيشيرت','بنطلون','بنطال','جاكيت','فستان','فساتين','ساعه يد','نظاره','كوتشي','هودي','عبايه','طرحه','بدله','بليزر']],
  [9, ['عجله','دراجه','بسكليته','بسكلات','سكوتر','دمبل','اوزان','جهاز مشي','مشايه كهربائيه','treadmill','جيم','كوره','اجهزه رياضيه','صيد','خيمه','تخييم','جيتار','عود','بيانو','كيبورد موسيقي']],
  [10, ['صيانه','تصليح','خدمه','خدمات','نقل عفش','ونش','دروس','مدرس','تصميم','برمجه','تسويق','نظافه','تشطيب','نقاشه','سباكه','كهرباء','حداد']],
];
buildLexicon(normAr);
const SMART_KEYWORDS = [];
for (const [cat, kws] of CATEGORY_KEYWORDS) for (const kw of kws) SMART_KEYWORDS.push([normAr(kw), cat]);
SMART_KEYWORDS.sort((a, b) => b[0].length - a[0].length); // longest first: عربيه اطفال beats عربيه

app.get('/api/meta/smart-suggest', (req, res) => {
  const title = normAr(req.query.title);
  if (!title || title.length < 3) return res.json({ suggested_category_id: null, similar: null });
  let suggested = null;
  for (const [kw, cat] of SMART_KEYWORDS) {
    if (title.includes(kw)) { suggested = cat; break; }
  }
  const tokens = title.split(' ').filter(w => w.length >= 3 && !AR_STOP.has(w)).slice(0, 4);
  let similar = null;
  if (tokens.length) {
    const normSql = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(title),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    const where = tokens.map(() => `${normSql} LIKE ?`).join(' OR ');
    const params = tokens.map(w => `%${w}%`);
    const scope = `status='active' AND price>0 AND listing_type='sale' AND (${where})`;
    const r = db.prepare(`SELECT COUNT(*) c, AVG(price) a, MIN(price) mn, MAX(price) mx FROM listings WHERE ${scope}`).get(...params);
    if (r.c >= 1) {
      const sample = db.prepare(`SELECT id, title, price FROM listings WHERE ${scope} ORDER BY views DESC, created_at DESC LIMIT 3`).all(...params);
      similar = { count: r.c, avg: Math.round(r.a), min: r.mn, max: r.mx, sample: sample.map(s => ({ id: s.id, title: s.title, price: s.price })) };
    }
  }
  res.json({ suggested_category_id: suggested, similar });
});

// Help assistant (read-only, no external AI): answers how-to questions and searches active listings. Changes nothing.
const ASSIST_HITS = new Map();
const ASSIST_TOPICS = [
  [['بيع','ابيع','أبيع','اعلان','إعلان','انزل','انشر','post','sell'], 'علشان تنزّل إعلان: دوس "أضف إعلان"، اكتب العنوان وهنقترح لك القسم والسعر المناسب، ضيف صور واضحة، وحدد المحافظة. الإعلان بيظهر بعد ما يتراجع.'],
  [['نصب','احتيال','امان','أمان','آمن','سلامه','سلامة','scam','safe'], 'للأمان: قابل البايع في مكان عام، افحص الحاجة قبل الدفع، ما تحوّلش فلوس قبل ما تشوف المنتج، ولو حاجة مش مظبوطة استخدم "إبلاغ" على الإعلان. صفحة "الأمان" فيها التفاصيل.'],
  [['سعر','اسعار','أسعار','بكام','price'], 'اكتب اسم الحاجة في خانة السؤال (مثلاً: آيفون 12) وأنا أجيب لك الإعلانات المشابهة وأسعارها. وفي صفحة "الأسعار" متوسطات الأقسام.'],
  [['شات','محادثه','محادثة','عرض','تفاوض','chat','offer'], 'من صفحة الإعلان دوس "كلّم البايع" أو "قدّم عرض". المحادثات والعروض في تبويب "المحادثات".'],
  [['مفضل','قارن','مقارنه','مقارنة','compare'], 'دوس على القلب لحفظ الإعلان في المفضلة، وعلامة المقارنة تضيفه لقائمة المقارنة (لحد 4 إعلانات).'],
  [['مطلوب','عايز','عاوز','wanted'], 'لو مش لاقي اللي بتدور عليه، أضف طلب في "مطلوب" والبايعين هيتواصلوا معاك.'],
  [['مميز','تمييز','featured','اعلن مميز'], 'الإعلان المميز بيظهر في الأول. التسعيرة والدفع بيظهروا وقت التمييز في صفحة الإعلان.'],
];
app.post('/api/assistant', (req, res) => {
  const ip = req.ip || 'x', now = Date.now(), h = (ASSIST_HITS.get(ip) || []).filter(t => now - t < 60000);
  if (!RL_OFF && h.length >= 20) return res.status(429).json({ error: 'استنى دقيقة وجرّب تاني' });
  h.push(now); ASSIST_HITS.set(ip, h); if (ASSIST_HITS.size > 5000) ASSIST_HITS.clear();
  const raw = String((req.body && req.body.q) || '').slice(0, 120), q = normAr(raw);
  const hints = ['إزاي أبيع؟', 'إزاي أتجنب النصب؟', 'بكام آيفون 12؟', 'إزاي أقارن إعلانات؟'];
  if (q.length < 2) return res.json({ answer: 'اسألني عن البيع والشراء والأمان، أو اكتب اسم حاجة وأدوّر لك عليها.', hints, listings: [] });
  for (const [kws, ans] of ASSIST_TOPICS) if (kws.some(k => q.includes(normAr(k)))) {
    return res.json({ answer: ans, hints, listings: [] });
  }
  const tokens = q.split(' ').filter(w => w.length >= 3 && !AR_STOP.has(w)).slice(0, 4);
  if (!tokens.length) return res.json({ answer: 'ما فهمتش السؤال. جرّب واحد من الاقتراحات.', hints, listings: [] });
  const normSql = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(title),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
  const where = tokens.map(() => `${normSql} LIKE ?`).join(' OR ');
  const rows = db.prepare(`SELECT id, title, price FROM listings WHERE status='active' AND (${where}) ORDER BY views DESC, created_at DESC LIMIT 3`).all(...tokens.map(w => `%${w}%`));
  if (!rows.length) return res.json({ answer: 'ما لقيتش إعلانات مطابقة دلوقتي. تقدر تضيف طلب في "مطلوب".', hints, listings: [] });
  res.json({ answer: 'لقيت ' + rows.length + ' إعلان قريب:', hints, listings: rows.map(r => ({ id: r.id, title: r.title, price: r.price })) });
});

app.get('/api/meta', (req, res) => {
  const demo = demoData();
  res.json({ demo: demo.total > 0 || (process.env.SOUQ_DEMO !== '0' && process.env.NODE_ENV !== 'production'),
    demo_data: { present: demo.listings > 0 || (demo.users > 0 && getSetting('demo_cleared') !== '1'), users: demo.users, listings: demo.listings, cleared: getSetting('demo_cleared') === '1' },
    real_mode: REAL_RUN,  donate_max: DONATE_MAX, 
    rate_limits: RL_OFF ? 'off' : 'on',
    store_name: getSetting('store_name'),
    announcement: getSetting('announcement'),
    featured_price: Number(getSetting('featured_price', '15')),
    governorates: GOVERNORATES,
    conditions: CONDITIONS,
    categories: db.prepare('SELECT * FROM categories ORDER BY sort').all(),
    category_attrs: CATEGORY_ATTRS,
  });
});

// M53 rental-return reminders: when an accepted rent's computed end date passes and the listing
// is still 'rented', remind the owner once (end_reminded flag) to confirm the return and repost.
function rentalSweep() {
  const rows = db.prepare(`
    SELECT rr.id, rr.start_date, rr.periods, l.title, l.user_id, l.rent_period
    FROM rent_requests rr JOIN listings l ON l.id=rr.listing_id
    WHERE rr.status='accepted' AND rr.end_reminded=0 AND l.status='rented'`).all();
  let reminded = 0;
  for (const r of rows) {
    const factor = r.rent_period === 'week' ? 7 : r.rent_period === 'month' ? 30 : 1;
    const end = db.prepare("SELECT date(?, '+' || ? || ' days') e").get(r.start_date, r.periods * factor).e;
    if (end && end < cairoDay()) {
      notify(r.user_id, 'rent_end', `⏰ إيجار «${r.title}» المفروض خلص`,
        `مدة الإيجار خلصت يوم ${end} — راجع استلام الحاجة مع المستأجر، ولو كل حاجة تمام أعد نشر الإعلان`, '/my/rentals');
      db.prepare('UPDATE rent_requests SET end_reminded=1 WHERE id=?').run(r.id);
      reminded++;
    }
  }
  return reminded;
}
rentalSweep();
setInterval(rentalSweep, 60 * 60 * 1000).unref();

// Active listings older than 30 days get one reminder to renew (repost) or mark sold. Never hides anything.
export function staleSweep() {
  const rows = db.prepare("SELECT id,user_id,title FROM listings WHERE status='active' AND stale_notified=0 AND created_at < datetime('now','-30 days') LIMIT 200").all();
  for (const r of rows) {
    notify(r.user_id, 'stale', `إعلانك «${r.title}» بقاله شهر`, 'لو لسه متاح جدّده عشان يطلع فوق، ولو اتباع علّمه «اتباع».', '/my/listings');
    db.prepare('UPDATE listings SET stale_notified=1 WHERE id=?').run(r.id);
  }
  return rows.length;
}
staleSweep();
setInterval(staleSweep, 6 * 60 * 60 * 1000).unref();

// ---------- listings ----------
app.get('/api/search/trending', (req, res) => {
  const rows = db.prepare('SELECT q, count FROM search_terms ORDER BY count DESC, last_at DESC LIMIT 8').all();
  res.json({ trending: rows });
});

app.get('/api/listings/price-drops', (req, res) => {
  const rows = db.prepare(`
    SELECT l.* FROM listings l
    WHERE l.status='active' AND l.price > 0
      AND EXISTS (SELECT 1 FROM price_history ph WHERE ph.listing_id=l.id AND ph.price > l.price)
    ORDER BY l.updated_at DESC LIMIT 12`).all();
  const user = optionalUser(req);
  res.json({ listings: rows.map(l => listingCard(l, user?.id)) });
});

app.get('/api/search/suggest', (req, res) => {
  const raw = String(req.query.q || '').trim().slice(0, 60);
  const nq = normAr(asciiDigits(raw));
  if (nq.length < 2) return res.json({ suggestions: [], categories: [] });
  const norm = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(title),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
  const toks = nq.split(' ').filter(Boolean).slice(0, 4);
  // every typed word (or a synonym of it) must appear; titles that start with the typed text come first
  const conds = toks.map(w => `(${expand(w).map(() => `${norm} LIKE ? ESCAPE '\\'`).join(' OR ')})`).join(' AND ');
  const ps = toks.flatMap(w => expand(w).map(v => `%${v.replace(/[%_\\]/g, m => '\\' + m)}%`));
  const rows = db.prepare(`SELECT id, title, price FROM listings WHERE status='active' AND ${conds} ORDER BY (${norm} LIKE ? ESCAPE '\\') DESC, featured DESC, views DESC, id DESC LIMIT 6`).all(...ps, `${nq.replace(/[%_\\]/g, m => '\\' + m)}%`);
  const cats = db.prepare('SELECT id, name_ar FROM categories').all().filter(c => normAr(c.name_ar).includes(nq)).slice(0, 3);
  let did_you_mean = null;
  if (!rows.length) { const v = vocabulary(); const fixed = toks.map(w => closest(w, v) || w); if (fixed.join(' ') !== toks.join(' ')) did_you_mean = fixed.join(' '); }
  res.json({ suggestions: rows, categories: cats, ...(did_you_mean ? { did_you_mean } : {}) });
});

function vocabulary() {
  const m = new Map();
  for (const r of db.prepare("SELECT title FROM listings WHERE status='active' ORDER BY id DESC LIMIT 3000").all())
    for (const w of normAr(asciiDigits(r.title)).split(' ')) if (w.length >= 3 && !/^\d+$/.test(w)) m.set(w, (m.get(w) || 0) + 1);
  return m;
}
const termHits = new Map();
setInterval(() => termHits.clear(), 3600000).unref();
function searchTermOk(ip) { const n = (termHits.get(ip) || 0) + 1; termHits.set(ip, n); return n <= (Number(process.env.SOUQ_TERM_LIMIT) || 30); }
app.get('/api/listings', async (req, res) => {
  const { q, category, min, max, governorate, condition, sort, featured, status } = req.query;
  const where = [];
  const params = [];
  const scoreParams = [];
  const viewer = status === 'all' ? optionalUser(req) : null;
  const wantStatus = status === 'all' ? null : 'active';
  if (wantStatus) { where.push('l.status=?'); params.push(wantStatus); }
  else if (!(viewer && viewer.is_admin)) where.push("l.status IN ('active','sold')"); // moderated listings never leak to the public
  let scoreExpr = null;
  let meiliIds = null;
  let qClause = null, correctedQ = null, relaxed = false;
  if (q) {
    // M55 tokenized normalized-Arabic search: every token must hit title or description (AND across
    // tokens, OR across fields), matched on normalized forms so ايفون finds آيفون and ة/ه unify.
    // Fallback to the legacy contiguous LIKE for queries with no usable token (e.g. 1-char).
    const normSql = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(l.title),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    const normDesc = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(l.description,'')),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    const nq0 = normAr(asciiDigits(q));
    let toks = nq0.split(' ').filter(w => w.length >= 2).slice(0, 4);
    const hit = (w) => expand(w).some(v => db.prepare(`SELECT 1 FROM listings l WHERE l.status='active' AND (${normSql} LIKE ? OR ${normDesc} LIKE ?) LIMIT 1`).get(`%${v}%`, `%${v}%`));
    // typo tolerance: a word that matches nothing is replaced by the closest word used in active titles
    if (toks.length && !meiliEnabled()) {
      let vocab = null; const fixed = [];
      toks = toks.map(w => {
        if (/^\d+$/.test(w) || hit(w)) return w;
        vocab = vocab || vocabulary();
        const c = closest(w, vocab); if (c) { fixed.push([w, c]); return c; } return w;
      });
      if (fixed.length) correctedQ = toks.join(' ');
    }
    const nq = toks.length ? toks.join(' ') : nq0;
    // optional Meilisearch: ranked ids replace the LIKE matching; every other filter still applies. null = fall back.
    meiliIds = meiliEnabled() && toks.length ? await searchIds(String(q)) : null;
    if (meiliIds) {
      where.push(meiliIds.length ? `l.id IN (${meiliIds.map(() => '?').join(',')})` : '0');
      params.push(...meiliIds);
    } else if (toks.length) {
      // each word may match any of its synonyms (ايفون / iphone / آيفون); all words must match (AND)
      const clause = (join) => toks.map(w => { const vs = expand(w); return `(${vs.map(() => `${normSql} LIKE ? OR ${normDesc} LIKE ?`).join(' OR ')})`; }).join(join);
      const clauseParams = toks.flatMap(w => expand(w).flatMap(v => [`%${v}%`, `%${v}%`]));
      qClause = { and: clause(' AND '), or: clause(' OR '), params: clauseParams, n: toks.length };
      where.push('@@Q@@'); params.push(...clauseParams);
    } else {
      where.push('(l.title LIKE ? OR l.description LIKE ?)'); params.push(`%${q}%`, `%${q}%`);
    }
    // relevance scoring: title token = 3, description token = 1, full normalized phrase in title = +8,
    // recency (<7 days) = +2, popularity = +min(views/50, 3). Applied only when no explicit sort.
    const parts = [];
    for (const w of toks) {
      const vs = expand(w);
      parts.push(`(CASE WHEN ${vs.map(() => `${normSql} LIKE ?`).join(' OR ')} THEN 3 WHEN ${vs.map(() => `${normDesc} LIKE ?`).join(' OR ')} THEN 1 ELSE 0 END)`);
      scoreParams.push(...vs.map(v => `%${v}%`), ...vs.map(v => `%${v}%`));
    }
    if (nq.length >= 4) { parts.push(`(CASE WHEN ${normSql} LIKE ? THEN 8 ELSE 0 END)`); scoreParams.push(`%${nq}%`); }
    parts.push("(CASE WHEN l.created_at >= datetime('now','-7 days') THEN 2 ELSE 0 END)");
    parts.push('MIN(l.views/50, 3)');
    if (toks.length && !meiliIds) scoreExpr = parts.join(' + ');
  }
  if (false) {
    const term = '';
    db.prepare("INSERT INTO search_terms (q, count, last_at) VALUES (?, 1, datetime('now')) ON CONFLICT(q) DO UPDATE SET count=count+1, last_at=datetime('now')").run(term);
  }
  if (category) { where.push('l.category_id=?'); params.push(Number(category)); }
  if (['rent', 'sale', 'donate'].includes(req.query.type)) { where.push('l.listing_type=?'); params.push(req.query.type); }
  if (min) { where.push('l.price>=?'); params.push(Number(min)); }
  if (max) { where.push('l.price<=?'); params.push(Number(max)); }
  if (governorate) { where.push('l.governorate=?'); params.push(governorate); }
  if (req.query.drops === '1') { where.push("l.price > 0 AND EXISTS (SELECT 1 FROM price_history ph WHERE ph.listing_id=l.id AND ph.price > l.price)"); }
  if (req.query.city) { where.push('l.city LIKE ?'); params.push(`%${String(req.query.city).trim().replace(/[%_]/g, '')}%`); }
  if (condition) { where.push('l.condition=?'); params.push(condition); }
  // M62 structured spec filters: attr_<key> exact for selects, attr_<key>_min/_max ranges for numbers.
  // Keys come only from the server-side schema for the selected category (never from the client).
  if (category) {
    const slugRow = db.prepare('SELECT slug FROM categories WHERE id=?').get(Number(category));
    if (slugRow) {
      for (const f of attrsForSlug(slugRow.slug)) {
        if (f.type === 'select') {
          const v = req.query[`attr_${f.key}`];
          if (typeof v === 'string' && f.options.includes(v)) { where.push(`json_extract(l.attrs, '$.${f.key}') = ?`); params.push(v); }
        } else {
          const mnRaw = req.query[`attr_${f.key}_min`], mxRaw = req.query[`attr_${f.key}_max`];
          const mn = Number(mnRaw), mx = Number(mxRaw);
          if (mnRaw !== undefined && Number.isFinite(mn)) { where.push(`CAST(json_extract(l.attrs, '$.${f.key}') AS INTEGER) >= ?`); params.push(Math.trunc(mn)); }
          if (mxRaw !== undefined && Number.isFinite(mx)) { where.push(`CAST(json_extract(l.attrs, '$.${f.key}') AS INTEGER) <= ?`); params.push(Math.trunc(mx)); }
        }
      }
    }
  }
  if (req.query.seller) { where.push('l.user_id=?'); params.push(Number(req.query.seller)); }
  if (featured === '1') where.push('l.featured=1');
  if (req.query.verified === '1') where.push('EXISTS (SELECT 1 FROM users vu WHERE vu.id=l.user_id AND vu.verified=1)');
  let order = 'l.featured DESC, l.created_at DESC';
  if (scoreExpr && !sort) order = `(${scoreExpr}) DESC, l.featured DESC, l.created_at DESC`;
  if (sort === 'price_asc') order = 'l.price ASC';
  if (sort === 'price_desc') order = 'l.price DESC';
  if (sort === 'newest') order = 'l.created_at DESC';
  if (sort === 'views') order = 'l.views DESC';
  if (meiliIds && meiliIds.length && !sort) order = `CASE l.id ${meiliIds.map((id, i) => `WHEN ${Number(id)} THEN ${i}`).join(' ')} END, l.featured DESC`;
  let nearGov = null;
  if (sort === 'near') {
    const me = optionalUser(req);
    nearGov = (typeof req.query.near === 'string' && req.query.near.trim()) || (me && me.governorate) || null;
    if (nearGov) order = '(l.governorate=?) DESC, l.featured DESC, l.created_at DESC';
  }
  const page = Math.min(10000, Math.max(1, Math.floor(Number(req.query.page)) || 1));
  const mkBase = (qsql) => `FROM listings l ${where.length ? 'WHERE ' + where.map(w => w === '@@Q@@' ? `(${qsql})` : w).join(' AND ') : ''}`;
  let base = mkBase(qClause ? qClause.and : '');
  let total = db.prepare(`SELECT COUNT(*) c ${base}`).get(...params).c;
  // nothing matches every word: show listings that match some of the words, and say so
  if (!total && qClause && (qClause.n||0) > 1) { base = mkBase(qClause.or); total = db.prepare(`SELECT COUNT(*) c ${base}`).get(...params).c; relaxed = total > 0; }
  // only searches that found something feed the trending list (stops junk and abuse from polluting it)
  if (q && total > 0 && !status && String(q).trim().length >= 2 && String(q).trim().length <= 40 && !/[<>]|https?:|www\./i.test(String(q)) && searchTermOk(req.ip)) {
    db.prepare("INSERT INTO search_terms (q, count, last_at) VALUES (?, 1, datetime('now')) ON CONFLICT(q) DO UPDATE SET count=count+1, last_at=datetime('now')").run(normAr(asciiDigits(q)).slice(0, 40));
  }
  const finalParams = (scoreExpr && !sort) ? [...params, ...scoreParams] : params;
  const rows = db.prepare(`SELECT l.* ${base} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...finalParams, ...(nearGov ? [nearGov] : []), PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const user = optionalUser(req);
  res.json({ count: total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), ...(correctedQ ? { corrected_q: correctedQ } : {}), ...(relaxed ? { relaxed: true } : {}), listings: rows.map(l => listingCard(l, user?.id)) });
});

app.get('/api/compare', (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(x => Number(x)).filter(n => Number.isInteger(n) && n > 0).slice(0, 3);
  if (!ids.length) return res.status(400).json({ error: 'ids required' });
  let user = null;
  try { const t = (req.headers.authorization || '').replace('Bearer ', ''); if (t) user = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > datetime('now','-30 days')").get(hashToken(t)) || null; } catch {}
  const rows = ids.map(id => db.prepare("SELECT * FROM listings WHERE id=? AND status='active'").get(id)).filter(Boolean);
  res.json({ listings: rows.map(l => ({ ...listingCard(l, user?.id), category_id: l.category_id, negotiable: l.negotiable, city: l.city, description: String(l.description || '').slice(0, 140) })) });
});

app.get('/api/listings/:id', (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  const user = optionalUser(req);
  // moderated (hidden/rejected) listings are visible only to their owner and admins
  if (['hidden', 'rejected'].includes(l.status) && !(user && (user.is_admin || user.id === l.user_id))) return res.status(404).json({ error: 'not found' });
  // count a view once per viewer per hour; the owner's own views never count
  if (l.status === 'active' && (!user || user.id !== l.user_id)) {
    const key = user ? 'u:' + user.id : 'ip:' + String(req.ip || 'anon');
    const recent = db.prepare("SELECT 1 AS x FROM listing_views WHERE listing_id=? AND viewer_key=? AND viewed_at > datetime('now','-1 hour')").get(l.id, key);
    if (!recent) {
      db.prepare("INSERT INTO listing_views(listing_id,viewer_key,viewed_at) VALUES (?,?,datetime('now')) ON CONFLICT(listing_id,viewer_key) DO UPDATE SET viewed_at=datetime('now')").run(l.id, key);
      db.prepare('UPDATE listings SET views=views+1 WHERE id=?').run(l.id);
    }
    l.views = db.prepare('SELECT views FROM listings WHERE id=?').get(l.id).views;
  }
  const similar = db.prepare("SELECT * FROM listings WHERE category_id=? AND status='active' AND id!=? ORDER BY featured DESC, views DESC LIMIT 6").all(l.category_id, l.id);
  const myRating = user ? db.prepare('SELECT stars,comment FROM ratings WHERE rater_id=? AND ratee_id=? AND listing_id=?').get(user.id, l.user_id, l.id) : null;
  res.json({
    ...listingCard(l, user?.id),
    description: l.description,
    attrs: (() => { try { return JSON.parse(l.attrs || '{}'); } catch { return {}; } })(),
    rent_min: l.rent_min, rent_max: l.rent_max, rent_deposit: l.rent_deposit,
    images: listingImages(l.id),
    seller: sellerSummary(l.user_id),
    price_index: priceIndex(l),
    category: db.prepare('SELECT * FROM categories WHERE id=?').get(l.category_id),
    similar: similar.map(s => listingCard(s, user?.id)),
    my_rating_of_seller: myRating || null,
    can_rate: !!user && user.id !== l.user_id,
  });
});

function validateListingBody(b) {
  const errors = [];
  if (!b.title || String(b.title).trim().length < 3 || String(b.title).trim().length > 120) errors.push('title');
  if (b.price === undefined || b.price === null || !Number.isFinite(Number(b.price)) || Number(b.price) < 0 || Number(b.price) > 1e9) errors.push('price');
  if (!b.category_id || !db.prepare('SELECT 1 FROM categories WHERE id=?').get(Number(b.category_id))) errors.push('category');
  if (b.condition && !CONDITIONS.includes(b.condition)) errors.push('condition');
  if (b.governorate && !GOVERNORATES.includes(b.governorate)) errors.push('governorate');
  if (b.listing_type !== undefined && !['sale', 'rent', 'donate'].includes(b.listing_type)) errors.push('listing_type');
  if (b.listing_type === 'donate') {
    const pr = Number(b.price);
    if (!Number.isInteger(pr) || pr < 1 || pr > DONATE_MAX) errors.push('donate_price');
  }
  if (b.listing_type === 'rent') {
    if (!RENT_PERIODS.includes(b.rent_period)) errors.push('rent_period');
    if (b.rent_min !== undefined && b.rent_min !== null && (!Number.isInteger(Number(b.rent_min)) || Number(b.rent_min) < 1)) errors.push('rent_min');
    if (b.rent_max !== undefined && b.rent_max !== null && (!Number.isInteger(Number(b.rent_max)) || Number(b.rent_max) < 1)) errors.push('rent_max');
    if (b.rent_min && b.rent_max && Number(b.rent_max) < Number(b.rent_min)) errors.push('rent_max');
    if (b.rent_deposit !== undefined && b.rent_deposit !== null && (isNaN(Number(b.rent_deposit)) || Number(b.rent_deposit) < 0)) errors.push('rent_deposit');
  }
  return errors;
}

// M59 wanted-match alerts: when a new listing matches an open wanted post (same category, within
// budget, and at least one significant shared normalized title token), notify the wanter.
function matchWantedPosts(listingId) {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(listingId);
  if (!l) return;
  const ltoks = new Set(normAr(l.title).split(' ').filter(w => w.length >= 3 && !AR_STOP.has(w)));
  if (!ltoks.size) return;
  const wants = db.prepare("SELECT * FROM wanted_posts WHERE status='open' AND category_id=? AND user_id != ? AND (max_budget = 0 OR max_budget >= ?)")
    .all(l.category_id, l.user_id, l.price);
  for (const w of wants) {
    const wtoks = normAr(w.title).split(' ').filter(t => t.length >= 3 && !AR_STOP.has(t));
    if (!wtoks.some(t => ltoks.has(t))) continue;
    notify(w.user_id, 'wanted', 'حاجة طلبتها اتنشرت دلوقتي 🎯',
      `«${l.title}» بـ ${l.price > 0 ? l.price.toLocaleString('ar-EG') + ' ج.م' : 'السعر عند الاتفاق'} — شبه طلبك «${w.title}»`, `/listing/${l.id}`);
  }
}

app.post('/api/listings', auth, async (req, res) => {
  const recentAds = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND created_at > datetime('now','-1 hour')").get(req.user.id).c;
  if (!RL_OFF && recentAds >= 10) return res.status(429).json({ error: 'rate limited', retry: 'ساعة واحدة' });
  const b = req.body || {};
  const errors = validateListingBody(b);
  if (errors.length) return res.status(400).json({ error: 'invalid fields', fields: errors });
  const catSlug = db.prepare('SELECT slug FROM categories WHERE id=?').get(Number(b.category_id))?.slug || '';
  const av = validateAttrs(catSlug, b.attrs);
  if (!av.ok) return res.status(400).json({ error: 'invalid attrs', detail: av.error });
  const sani = await sanitizeImageList(b.images, req.user.id);
  if (!RL_OFF && sani.rateLimited) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
  const images = sani.images;
  const risky = scanScam(`${b.title} ${b.description || ''}`);
  const tx = db.transaction(() => {
    const id = db.prepare(`INSERT INTO listings(user_id,title,description,price,negotiable,category_id,condition,governorate,city,risky,listing_type,rent_period,rent_min,rent_max,rent_deposit,attrs)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.user.id, String(b.title).trim(), String(b.description || '').slice(0, 4000), Number(b.price),
      (b.negotiable && b.listing_type !== 'donate') ? 1 : 0, Number(b.category_id), b.condition || 'جيد', b.governorate || '', b.city || '', risky,
      b.listing_type === 'rent' ? 'rent' : b.listing_type === 'donate' ? 'donate' : 'sale',
      b.listing_type === 'rent' ? b.rent_period : null,
      b.listing_type === 'rent' && b.rent_min ? Number(b.rent_min) : null,
      b.listing_type === 'rent' && b.rent_max ? Number(b.rent_max) : null,
      b.listing_type === 'rent' && b.rent_deposit !== undefined && b.rent_deposit !== null && b.rent_deposit !== '' ? Number(b.rent_deposit) : null,
      JSON.stringify(av.clean)
    ).lastInsertRowid;
    db.prepare('INSERT INTO price_history(listing_id,price) VALUES (?,?)').run(id, Number(b.price));
    let pos = 0;
    for (const dataUrl of images) {
      const fname = saveDataUrlImage(dataUrl, UPLOADS_DIR);
      if (fname) db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(id, fname, pos++);
    }
    return id;
  });
  const id = tx();
  matchSavedSearches(id);
  matchWantedPosts(id);
  res.status(201).json({ id });
});

app.post('/api/listings/:id/duplicate', auth, (req, res) => {
  const src = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!src) return res.status(404).json({ error: 'not found' });
  if (src.user_id !== req.user.id) return res.status(403).json({ error: 'not yours' });
  const recentAds = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND created_at > datetime('now','-1 hour')").get(req.user.id).c;
  if (!RL_OFF && recentAds >= 10) return res.status(429).json({ error: 'rate limited', retry: 'ساعة واحدة' });
  const tx = db.transaction(() => {
    const id = db.prepare(`INSERT INTO listings(user_id,title,description,price,negotiable,category_id,condition,governorate,city,risky,listing_type,rent_period,rent_min,rent_max,rent_deposit)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.user.id, src.title, src.description, src.price, src.negotiable, src.category_id, src.condition, src.governorate, src.city, src.risky,
      src.listing_type, src.rent_period, src.rent_min, src.rent_max, src.rent_deposit
    ).lastInsertRowid;
    db.prepare('INSERT INTO price_history(listing_id,price) VALUES (?,?)').run(id, src.price);
    const imgs = db.prepare('SELECT filename, position FROM listing_images WHERE listing_id=? ORDER BY position').all(src.id);
    for (const im of imgs) db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(id, im.filename, im.position);
    return id;
  });
  const id = tx();
  matchSavedSearches(id);
  matchWantedPosts(id);
  res.status(201).json({ id });
});

// ---------- rental requests (M50) ----------
app.post('/api/listings/:id/rent-requests', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.listing_type !== 'rent') return res.status(400).json({ error: 'not a rental' });
  if (l.status !== 'active') return res.status(400).json({ error: 'not available' });
  if (l.user_id === req.user.id) return res.status(400).json({ error: 'own listing' });
  const b = req.body || {};
  const periods = Number(b.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 1000) return res.status(400).json({ error: 'invalid fields', fields: ['periods'] });
  if (l.rent_min && periods < l.rent_min) return res.status(400).json({ error: 'below min', min: l.rent_min });
  if (l.rent_max && periods > l.rent_max) return res.status(400).json({ error: 'above max', max: l.rent_max });
  const sd = String(b.start_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || isNaN(Date.parse(sd))) return res.status(400).json({ error: 'invalid fields', fields: ['start_date'] });
  if (db.prepare("SELECT 1 FROM rent_requests WHERE listing_id=? AND renter_id=? AND status='pending'").get(l.id, req.user.id))
    return res.status(409).json({ error: 'already requested' });
  let rate = l.price;
  if (b.proposed_rate !== undefined && b.proposed_rate !== null && b.proposed_rate !== '') {
    rate = Number(b.proposed_rate);
    if (!isFinite(rate) || rate <= 0 || rate > l.price) return res.status(400).json({ error: 'invalid fields', fields: ['proposed_rate'] });
    if (rate < l.price * 0.3) return res.status(400).json({ error: 'proposed rate too low', fields: ['proposed_rate'] });
  }
  const total = Math.round(rate * periods);
  const note = String(b.note || '').slice(0, 300);
  const id = db.prepare('INSERT INTO rent_requests(listing_id,renter_id,start_date,periods,total,rate,note) VALUES (?,?,?,?,?,?,?)').run(l.id, req.user.id, sd, periods, total, rate, note).lastInsertRowid;
  db.prepare('INSERT OR IGNORE INTO conversations(listing_id,buyer_id,seller_id) VALUES (?,?,?)').run(l.id, req.user.id, l.user_id);
  notify(l.user_id, 'rent_request', 'طلب إيجار جديد', `${req.user.name} عايز يأجّر «${l.title}» لمدة ${periods}${rate < l.price ? ` بسعر ${rate} بدل ${l.price}` : ''} (${total} ج.م)`, `/my/rentals`);
  res.status(201).json({ id, total, rate });
});

app.get('/api/rent-requests', auth, (req, res) => {
  const asOwner = db.prepare(`SELECT r.*, l.title, l.price, l.rent_period, l.user_id AS owner_id, u.name AS renter_name,
    (SELECT id FROM conversations c WHERE c.listing_id=r.listing_id AND c.buyer_id=r.renter_id) AS conversation_id
    FROM rent_requests r JOIN listings l ON l.id=r.listing_id JOIN users u ON u.id=r.renter_id
    WHERE l.user_id=? ORDER BY r.created_at DESC LIMIT 100`).all(req.user.id);
  const asRenter = db.prepare(`SELECT r.*, l.title, l.price, l.rent_period, l.user_id AS owner_id, u.name AS owner_name,
    (SELECT id FROM conversations c WHERE c.listing_id=r.listing_id AND c.buyer_id=r.renter_id) AS conversation_id
    FROM rent_requests r JOIN listings l ON l.id=r.listing_id JOIN users u ON u.id=l.user_id
    WHERE r.renter_id=? ORDER BY r.created_at DESC LIMIT 100`).all(req.user.id);
  res.json({ incoming: asOwner, outgoing: asRenter });
});

app.post('/api/rent-requests/:id/respond', auth, (req, res) => {
  const r = db.prepare('SELECT r.*, l.user_id AS owner_id, l.title FROM rent_requests r JOIN listings l ON l.id=r.listing_id WHERE r.id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (r.owner_id !== req.user.id) return res.status(403).json({ error: 'not yours' });
  if (r.status !== 'pending') return res.status(400).json({ error: 'already handled' });
  const action = (req.body || {}).action;
  if (!['accept', 'decline'].includes(action)) return res.status(400).json({ error: 'action accept|decline' });
  const tx = db.transaction(() => {
    db.prepare('UPDATE rent_requests SET status=? WHERE id=?').run(action === 'accept' ? 'accepted' : 'declined', r.id);
    if (action === 'accept') {
      db.prepare("UPDATE rent_requests SET status='declined' WHERE listing_id=? AND id!=? AND status='pending'").run(r.listing_id, r.id);
      db.prepare("UPDATE listings SET status='rented', updated_at=datetime('now') WHERE id=?").run(r.listing_id);
    }
  });
  tx();
  notify(r.renter_id, 'rent_request', action === 'accept' ? 'طلب الإيجار اتقبل ✅' : 'طلب الإيجار اترفض ❌',
    action === 'accept' ? `طلبك على «${r.title}» اتقبل — تواصل مع المالك للاستلام` : `طلبك على «${r.title}» اترفض`, `/listing/${r.listing_id}`);
  res.json({ ok: true, status: action === 'accept' ? 'accepted' : 'declined' });
});

app.post('/api/rent-requests/:id/cancel', auth, (req, res) => {
  const r = db.prepare('SELECT r.*, l.user_id AS owner_id FROM rent_requests r JOIN listings l ON l.id=r.listing_id WHERE r.id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'not found' });
  if (r.renter_id !== req.user.id) return res.status(403).json({ error: 'not yours' });
  if (r.status !== 'pending') return res.status(400).json({ error: 'already handled' });
  db.prepare("UPDATE rent_requests SET status='cancelled' WHERE id=?").run(r.id);
  res.json({ ok: true });
});

// Notify users whose saved searches match a freshly posted listing.
function matchSavedSearches(listingId) {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(listingId);
  if (!l) return;
  const searches = db.prepare('SELECT * FROM saved_searches WHERE user_id != ?').all(l.user_id);
  const hay = `${l.title} ${l.description || ''}`.toLowerCase();
  for (const ss of searches) {
    let q = {};
    try { q = JSON.parse(ss.query || '{}'); } catch {}
    if (q.q && !hay.includes(String(q.q).toLowerCase())) continue;
    if (q.category && Number(q.category) !== l.category_id) continue;
    if (q.governorate && q.governorate !== l.governorate) continue;
    if (q.condition && q.condition !== l.condition) continue;
    if (q.min_price !== undefined && q.min_price !== '' && l.price < Number(q.min_price)) continue;
    if (q.max_price !== undefined && q.max_price !== '' && l.price > Number(q.max_price)) continue;
    notify(ss.user_id, 'saved_search', `إعلان جديد يطابق بحثك «${ss.label}» 🔔`,
      `«${l.title}» بـ ${l.price > 0 ? l.price.toLocaleString('ar-EG') + ' ج.م' : 'السعر عند الاتفاق'}`, `/listing/${l.id}`);
  }
}

app.put('/api/listings/:id', auth, async (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  const b = req.body || {};
  const errors = validateListingBody({ ...l, ...b, category_id: b.category_id ?? l.category_id });
  if (errors.length) return res.status(400).json({ error: 'invalid fields', fields: errors });
  if (Array.isArray(b.images)) {
    const sani = await sanitizeImageList(b.images, req.user.id);
    if (!RL_OFF && sani.rateLimited) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
    b.images = sani.images;
  }
  const editSlug = db.prepare('SELECT slug FROM categories WHERE id=?').get(Number(b.category_id ?? l.category_id))?.slug || '';
  const currentAttrs = (() => { try { return JSON.parse(l.attrs || '{}'); } catch { return {}; } })();
  const av = validateAttrs(editSlug, b.attrs !== undefined ? b.attrs : currentAttrs);
  if (!av.ok) return res.status(400).json({ error: 'invalid attrs', detail: av.error });
  const risky = scanScam(`${b.title ?? l.title} ${b.description ?? l.description}`);
  const newPrice = Number(b.price ?? l.price);
  if (newPrice !== l.price) {
    db.prepare('INSERT INTO price_history(listing_id,price) VALUES (?,?)').run(l.id, l.price);
  }
  const newType = b.listing_type ?? l.listing_type;
  db.prepare(`UPDATE listings SET title=?, description=?, price=?, negotiable=?, category_id=?, condition=?, governorate=?, city=?, risky=?, listing_type=?, rent_period=?, rent_min=?, rent_max=?, rent_deposit=?, attrs=?, updated_at=datetime('now') WHERE id=?`)
    .run(String(b.title ?? l.title).trim(), String(b.description ?? l.description).slice(0, 4000), Number(b.price ?? l.price),
      (newType === 'donate' ? 0 : (b.negotiable ?? l.negotiable)) ? 1 : 0, Number(b.category_id ?? l.category_id), b.condition ?? l.condition,
      b.governorate ?? l.governorate, b.city ?? l.city, risky,
      newType, newType === 'rent' ? (b.rent_period ?? l.rent_period) : null,
      newType === 'rent' ? (b.rent_min ?? l.rent_min) : null,
      newType === 'rent' ? (b.rent_max ?? l.rent_max) : null,
      newType === 'rent' ? (b.rent_deposit ?? l.rent_deposit) : null,
      JSON.stringify(av.clean),
      l.id);
  if (Array.isArray(b.images)) {
    db.prepare('DELETE FROM listing_images WHERE listing_id=?').run(l.id);
    let pos = 0;
    for (const dataUrl of b.images.slice(0, 8)) {
      if (typeof dataUrl === 'string' && dataUrl.startsWith('/uploads/')) {
        const fname = dataUrl.replace('/uploads/', '');
        if (/^[\w.-]+$/.test(fname)) {
          db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(l.id, fname, pos++);
        }
      } else {
        const fname = saveDataUrlImage(dataUrl, UPLOADS_DIR);
        if (fname) db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(l.id, fname, pos++);
      }
    }
  }
  // price-drop alerts: everyone who favorited this active listing (except the seller) hears about a real price cut
  if (b.price !== undefined && l.status === 'active' && newPrice > 0 && l.price > 0 && newPrice < l.price) {
    const favs = db.prepare('SELECT user_id FROM favorites WHERE listing_id=? AND user_id != ?').all(l.id, l.user_id);
    const title = String(b.title ?? l.title).trim();
    for (const f of favs) {
      notify(f.user_id, 'price_drop', `السعر نزل 📉 «${title}»`,
        `من ${l.price.toLocaleString('en')} لـ ${newPrice.toLocaleString('en')} ج.م — إعلان في مفضلتك بقى أرخص`, `/listing/${l.id}`);
    }
  }
  res.json({ ok: true });
});

app.delete('/api/listings/:id', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  db.prepare('DELETE FROM listings WHERE id=?').run(l.id);
  res.json({ ok: true });
});

app.post('/api/listings/:id/sold', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  if (l.status === 'sold') return res.status(400).json({ error: 'already sold' });
  if (!req.user.is_admin && ['hidden', 'rejected'].includes(l.status)) return res.status(403).json({ error: 'under moderation' });
  db.prepare("UPDATE listings SET status='sold', sold_at=datetime('now') WHERE id=?").run(l.id);
  db.prepare('UPDATE users SET deals_completed=deals_completed+1 WHERE id=?').run(l.user_id);
  res.json({ ok: true });
});

app.post('/api/listings/:id/repost', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  // red-team: an owner could re-activate a listing the moderators hid or rejected, and sold/repost cycles farmed deals_completed
  if (!req.user.is_admin && ['hidden', 'rejected'].includes(l.status)) return res.status(403).json({ error: 'under moderation' });
  if (l.status === 'sold') db.prepare('UPDATE users SET deals_completed=MAX(0, deals_completed-1) WHERE id=?').run(l.user_id);
  db.prepare("UPDATE listings SET status='active', sold_at=NULL, created_at=datetime('now'), stale_notified=0 WHERE id=?").run(l.id);
  res.json({ ok: true });
});

app.post('/api/listings/:id/feature', auth, (req, res) => {
  // DEMO promotion: no payment processed; labeled demo in the UI.
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  db.prepare('UPDATE listings SET featured=1 WHERE id=?').run(l.id);
  res.json({ ok: true, demo: true, price: Number(getSetting('featured_price', '15')) });
});

// ---------- favorites ----------
app.post('/api/listings/:id/favorite', auth, (req, res) => {
  const l = db.prepare('SELECT id FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  const ex = db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND listing_id=?').get(req.user.id, l.id);
  if (ex) { db.prepare('DELETE FROM favorites WHERE user_id=? AND listing_id=?').run(req.user.id, l.id); return res.json({ favorite: false }); }
  db.prepare('INSERT INTO favorites(user_id,listing_id) VALUES (?,?)').run(req.user.id, l.id);
  res.json({ favorite: true });
});

app.get('/api/my/favorites', auth, (req, res) => {
  const rows = db.prepare('SELECT l.* FROM favorites f JOIN listings l ON l.id=f.listing_id WHERE f.user_id=? ORDER BY f.created_at DESC').all(req.user.id);
  res.json({ listings: rows.map(l => listingCard(l, req.user.id)) });
});

app.get('/api/my/listings', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM listings WHERE user_id=? ORDER BY created_at DESC').all(req.user.id);
  res.json({ listings: rows.map(l => listingCard(l, req.user.id)) });
});

// seller analytics: engagement per listing
app.get('/api/my/stats', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT l.id, l.title, l.status, l.views, l.price,
      (SELECT COUNT(*) FROM favorites f WHERE f.listing_id=l.id) AS favorites,
      (SELECT COUNT(*) FROM offers o WHERE o.listing_id=l.id) AS offers,
      (SELECT COUNT(*) FROM conversations c WHERE c.listing_id=l.id) AS chats
    FROM listings l WHERE l.user_id=? ORDER BY l.views DESC`).all(req.user.id);
  const totals = {
    views: rows.reduce((s, r) => s + r.views, 0),
    favorites: rows.reduce((s, r) => s + r.favorites, 0),
    offers: rows.reduce((s, r) => s + r.offers, 0),
    chats: rows.reduce((s, r) => s + r.chats, 0),
    active: rows.filter(r => r.status === 'active').length,
    sold: rows.filter(r => r.status === 'sold').length,
  };
  res.json({ totals, listings: rows });
});

// M54 seller analytics (تحليلاتي): funnel, revenue accounting, market price position, 14-day activity.
// All math is computed server-side from live tables.
app.get('/api/my/analytics', auth, (req, res) => {
  const uid = req.user.id;
  const my = db.prepare('SELECT id, title, price, category_id, status, views, listing_type, rent_period, created_at, sold_at FROM listings WHERE user_id=?').all(uid);
  const ids = my.map(l => l.id);
  const ph = ids.length ? ids.map(() => '?').join(',') : 'NULL';

  // funnel: views -> chats -> offers -> sold
  const chats = ids.length ? db.prepare(`SELECT COUNT(*) c FROM conversations WHERE listing_id IN (${ph})`).get(...ids).c : 0;
  const offers = ids.length ? db.prepare(`SELECT COUNT(*) c FROM offers WHERE listing_id IN (${ph})`).get(...ids).c : 0;
  const views = my.reduce((s, l) => s + l.views, 0);
  const soldRows = my.filter(l => l.status === 'sold');

  // revenue accounting: sold revenue + rental income from accepted rent requests
  const soldRevenue = soldRows.reduce((s, l) => s + (l.price || 0), 0);
  const rental = db.prepare(`
    SELECT COUNT(*) c, COALESCE(SUM(r.total),0) sum FROM rent_requests r
    JOIN listings l ON l.id=r.listing_id WHERE l.user_id=? AND r.status='accepted'`).get(uid);

  // market price position per active sale listing: percentile vs same-category active listings + median
  const pricePosition = my.filter(l => l.status === 'active' && l.price > 0 && (l.listing_type || 'sale') === 'sale').map(l => {
    const others = db.prepare("SELECT price FROM listings WHERE category_id=? AND status='active' AND price>0 AND listing_type='sale' AND id != ? ORDER BY price").all(l.category_id, l.id).map(r => r.price);
    const all = [...others, l.price].sort((a, b) => a - b);
    const mid = Math.floor(all.length / 2);
    const median = all.length % 2 ? all[mid] : Math.round((all[mid - 1] + all[mid]) / 2);
    const cheaper = others.filter(p => p < l.price).length;
    const percentile = others.length ? Math.round((cheaper / others.length) * 100) : null;
    const verdict = percentile === null ? 'unknown' : l.price <= median * 0.9 ? 'below' : l.price >= median * 1.1 ? 'above' : 'near';
    return { id: l.id, title: l.title, price: l.price, median, percentile, verdict };
  });

  // activity last 14 days: incoming messages + offers received, per day
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(cairoDay(-i));
  const cairoCount = (sql, ...args) => { const from = days[0]; const m = {}; for (const r of db.prepare(sql).all(...args, new Date(Date.parse(from) - 864e5).toISOString().slice(0, 10))) { const c = cairoParts(r.created_at); if (c) m[c.day] = (m[c.day] || 0) + 1; } return m; };
  const msgMap = ids.length ? cairoCount(`
    SELECT m.created_at FROM messages m
    JOIN conversations cv ON cv.id=m.conversation_id
    WHERE cv.listing_id IN (${ph}) AND m.sender_id != ? AND date(m.created_at) >= ?`, ...ids, uid) : {};
  const offMap = ids.length ? cairoCount(`
    SELECT created_at FROM offers
    WHERE listing_id IN (${ph}) AND date(created_at) >= ?`, ...ids) : {};
  const activity = days.map(d => ({ date: d, messages: msgMap[d] || 0, offers: offMap[d] || 0 }));

  // 30-day trend of this seller's own new listings, one point per day (zeros included)
  const days30 = [];
  for (let i = 29; i >= 0; i--) days30.push(cairoDay(-i));
  const newMap = {}; for (const r of db.prepare("SELECT created_at FROM listings WHERE user_id=? AND date(created_at) >= ?").all(uid, new Date(Date.parse(days30[0]) - 864e5).toISOString().slice(0, 10))) { const c = cairoParts(r.created_at); if (c) newMap[c.day] = (newMap[c.day] || 0) + 1; }
  const newListings = days30.map(d => ({ d, n: newMap[d] || 0 }));

  // M57 rental yield & occupancy: per rental listing, booked days vs days listed, income and monthly yield.
  const today = cairoDay();
  const rentals = my.filter(l => (l.listing_type || 'sale') === 'rent').map(l => {
    const factor = l.rent_period === 'week' ? 7 : l.rent_period === 'month' ? 30 : 1;
    const listedDays = Math.max(1, db.prepare("SELECT CAST(julianday('now') - julianday(?) AS INTEGER) d").get(l.created_at).d || 1);
    const reqs = db.prepare("SELECT start_date, periods, total FROM rent_requests WHERE listing_id=? AND status='accepted'").all(l.id);
    let booked = 0, income = 0, rentedNow = false, bookedUntil = null;
    for (const q of reqs) {
      const days = q.periods * factor;
      booked += days; income += q.total;
      const end = db.prepare("SELECT date(?, '+' || ? || ' days') e").get(q.start_date, days).e;
      if (end && q.start_date <= today && end >= today) rentedNow = true;
      if (end && end >= today && (!bookedUntil || end > bookedUntil)) bookedUntil = end;
    }
    return {
      id: l.id, title: l.title, rent_period: l.rent_period,
      listed_days: listedDays, booked_days: booked,
      occupancy: Math.min(100, Math.round((booked / listedDays) * 100)),
      income: Math.round(income), monthly_yield: Math.round((income / listedDays) * 30),
      rented_now: rentedNow, booked_until: bookedUntil,
    };
  });
  const rentalPortfolio = rentals.length ? {
    count: rentals.length,
    income: rentals.reduce((s, r) => s + r.income, 0),
    avg_occupancy: Math.round(rentals.reduce((s, r) => s + r.occupancy, 0) / rentals.length),
  } : null;

  // M58 time-to-sell: own avg days from created_at to sold_at vs market per category
  const mineDays = soldRows.filter(l => l.sold_at)
    .map(l => db.prepare('SELECT julianday(?) - julianday(?) d').get(l.sold_at, l.created_at).d)
    .filter(d => d != null && d >= 0);
  const mineTts = mineDays.length ? { count: mineDays.length, avg_days: Math.round(mineDays.reduce((s, d) => s + d, 0) / mineDays.length) } : null;
  const marketRows = db.prepare(`
    SELECT l.category_id, c.name_ar, c.icon, COUNT(*) n,
           CAST(ROUND(AVG(julianday(l.sold_at) - julianday(l.created_at))) AS INTEGER) avg_days
    FROM listings l JOIN categories c ON c.id = l.category_id
    WHERE l.status='sold' AND l.sold_at IS NOT NULL GROUP BY l.category_id ORDER BY avg_days`).all();
  const myActiveCats = new Set(my.filter(l => l.status === 'active').map(l => l.category_id));
  const ttsGlobal = db.prepare("SELECT CAST(ROUND(AVG(julianday(sold_at)-julianday(created_at))) AS INTEGER) d, COUNT(*) n FROM listings WHERE status='sold' AND sold_at IS NOT NULL").get();
  const timeToSell = {
    mine: mineTts,
    market: marketRows.filter(r => myActiveCats.has(r.category_id)),
    global_avg_days: ttsGlobal.d, global_count: ttsGlobal.n,
  };

  // M60 smart pricing advisor: per active sale listing, one concrete next action derived from
  // views/favorites/offers + market medians (M54) + market time-to-sell (M58).
  const advice = [];
  for (const l of my.filter(l => l.status === 'active' && (l.listing_type || 'sale') === 'sale')) {
    const listedDays = Math.max(0, db.prepare("SELECT CAST(julianday('now') - julianday(?) AS INTEGER) d").get(l.created_at).d || 0);
    const offersN = db.prepare('SELECT COUNT(*) c FROM offers WHERE listing_id=?').get(l.id).c;
    const favsN = db.prepare('SELECT COUNT(*) c FROM favorites WHERE listing_id=?').get(l.id).c;
    const pp = pricePosition.find(p => p.id === l.id);
    const mkt = marketRows.find(m => m.category_id === l.category_id);
    if (l.views === 0 && listedDays >= 3) {
      advice.push({ id: l.id, title: l.title, kind: 'no_views', days: listedDays });
    } else if (pp && pp.verdict === 'above' && offersN === 0) {
      advice.push({ id: l.id, title: l.title, kind: 'priced_high', median: pp.median, percentile: pp.percentile });
    } else if (mkt && listedDays > mkt.avg_days * 1.5 && offersN === 0 && pp) {
      advice.push({ id: l.id, title: l.title, kind: 'slow', days: listedDays, market_days: mkt.avg_days, median: pp.median });
    } else if (favsN >= 2 && offersN === 0) {
      advice.push({ id: l.id, title: l.title, kind: 'interested', favs: favsN });
    }
    if (advice.length >= 5) break;
  }

  res.json({
    funnel: { views, chats, offers, sold: soldRows.length },
    revenue: { sold_total: soldRevenue, sold_count: soldRows.length, sold_avg: soldRows.length ? Math.round(soldRevenue / soldRows.length) : 0, rental_total: Math.round(rental.sum), rental_count: rental.c },
    price_position: pricePosition,
    activity,
    new_listings: newListings,
    rentals, rental_portfolio: rentalPortfolio,
    time_to_sell: timeToSell,
    advice,
  });
});

// ---------- chat ----------
const isBlocked = (a, b) =>
  !!db.prepare('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(a, b, b, a);

app.post('/api/users/:id/block', auth, (req, res) => {
  const uid = Number(req.params.id);
  if (uid === req.user.id) return res.status(400).json({ error: 'cannot block yourself' });
  if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(uid)) return res.status(404).json({ error: 'not found' });
  db.prepare('INSERT OR IGNORE INTO blocks(blocker_id,blocked_id) VALUES (?,?)').run(req.user.id, uid);
  res.json({ ok: true, blocked: true });
});
app.delete('/api/users/:id/block', auth, (req, res) => {
  db.prepare('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?').run(req.user.id, Number(req.params.id));
  res.json({ ok: true, blocked: false });
});
app.get('/api/my/blocks', auth, (req, res) => {
  const rows = db.prepare('SELECT u.id, u.name FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY u.name').all(req.user.id);
  res.json({ blocks: rows });
});

app.post('/api/listings/:id/chat', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id === req.user.id) return res.status(400).json({ error: 'cannot chat with yourself' });
  if (isBlocked(l.user_id, req.user.id)) return res.status(403).json({ error: 'blocked' });
  let conv = db.prepare('SELECT * FROM conversations WHERE listing_id=? AND buyer_id=?').get(l.id, req.user.id);
  if (!conv) {
    if (['hidden', 'rejected'].includes(l.status)) return res.status(404).json({ error: 'not found' });
    // anti-spam: at most 20 new conversations per hour per account
    if (!RL_OFF && db.prepare("SELECT COUNT(*) c FROM conversations WHERE buyer_id=? AND created_at > datetime('now','-1 hour')").get(req.user.id).c >= 20)
      return res.status(429).json({ error: 'rate limited', retry: 'ساعة' });
    const id = db.prepare('INSERT INTO conversations(listing_id,buyer_id,seller_id) VALUES (?,?,?)').run(l.id, req.user.id, l.user_id).lastInsertRowid;
    conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(id);
  }
  res.status(201).json({ conversation_id: conv.id });
});

app.get('/api/conversations', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT c.*, l.title AS listing_title, l.price AS listing_price, l.status AS listing_status,
      (SELECT filename FROM listing_images WHERE listing_id=l.id ORDER BY position LIMIT 1) AS img,
      (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_body,
      (SELECT COUNT(*) FROM messages WHERE conversation_id=c.id AND sender_id!=? AND read_at IS NULL) AS unread
    FROM conversations c JOIN listings l ON l.id=c.listing_id
    WHERE c.buyer_id=? OR c.seller_id=?
    ORDER BY c.last_message_at DESC`).all(req.user.id, req.user.id, req.user.id);
  res.json({
    conversations: rows.map(c => ({
      id: c.id, listing_id: c.listing_id, listing_title: c.listing_title, listing_price: c.listing_price,
      listing_status: c.listing_status,
      image: c.img ? `/uploads/${c.img}` : null,
      other_party: sellerSummary(c.buyer_id === req.user.id ? c.seller_id : c.buyer_id),
      role: c.buyer_id === req.user.id ? 'buyer' : 'seller',
      last_message: c.last_body && c.last_body.startsWith('/chat-media/') ? '📷 صورة' : c.last_body,
      last_is_image: !!(c.last_body && c.last_body.startsWith('/chat-media/')),
      unread: c.unread, last_message_at: c.last_message_at,
    }))
  });
});

function getConvForUser(id, userId) {
  const c = db.prepare('SELECT * FROM conversations WHERE id=?').get(id);
  if (!c || (c.buyer_id !== userId && c.seller_id !== userId)) return null;
  return c;
}

app.get('/api/conversations/:id/messages', auth, (req, res) => {
  const c = getConvForUser(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  db.prepare('UPDATE messages SET read_at=datetime(\'now\') WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL').run(c.id, req.user.id);
  const msgs = db.prepare('SELECT id,sender_id,body,created_at,read_at,flagged FROM messages WHERE conversation_id=? ORDER BY id').all(c.id);
  const offers = db.prepare('SELECT * FROM offers WHERE listing_id=? AND (buyer_id=? OR seller_id=?) ORDER BY id DESC LIMIT 20').all(c.listing_id, c.buyer_id, c.seller_id);
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(c.listing_id);
  const otherId = c.buyer_id === req.user.id ? c.seller_id : c.buyer_id;
  res.json({
    messages: msgs, offers,
    listing: l ? listingCard(l, req.user.id) : null,
    other_party: sellerSummary(otherId),
    role: c.buyer_id === req.user.id ? 'buyer' : 'seller',
    blocked: isBlocked(c.buyer_id, c.seller_id),
    i_blocked: !!db.prepare('SELECT 1 FROM blocks WHERE blocker_id=? AND blocked_id=?').get(req.user.id, otherId),
  });
});

app.post('/api/conversations/:id/messages', auth, async (req, res) => {
  const c = getConvForUser(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  let body = String(req.body?.body || '').trim();
  // image message: client sends {image: dataUrl}; we save it and store the /uploads path as the body
  if (!body && typeof req.body?.image === 'string') {
    if (!RL_OFF && !uploadRateOk(req.user.id)) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
    const clean = await sanitizeDataUrl(req.body.image);
    const fname = clean ? saveDataUrlImage(clean, CHAT_MEDIA_DIR) : null;
    if (!fname) return res.status(400).json({ error: 'invalid image' });
    body = '/chat-media/' + fname;
  }
  if (!body) return res.status(400).json({ error: 'empty message' });
  const recentMsgs = db.prepare("SELECT COUNT(*) c FROM messages WHERE sender_id=? AND created_at > datetime('now','-5 minutes')").get(req.user.id).c;
  if (!RL_OFF && recentMsgs >= 30) return res.status(429).json({ error: 'rate limited', retry: '5 دقايق' });
  if (isBlocked(c.buyer_id, c.seller_id)) return res.status(403).json({ error: 'blocked' });
  // anti-spam: the same text more than 3 times in a minute is refused
  if (!RL_OFF && !body.startsWith('/chat-media/') && db.prepare("SELECT COUNT(*) c FROM messages WHERE sender_id=? AND body=? AND created_at > datetime('now','-1 minute')").get(req.user.id, body.slice(0, 2000)).c >= 3)
    return res.status(429).json({ error: 'rate limited', retry: 'دقيقة (رسالة متكررة)' });
  const flagged = body.startsWith('/chat-media/') ? 0 : scanChat(body);
  const tx = db.transaction(() => {
    const id = db.prepare('INSERT INTO messages(conversation_id,sender_id,body,flagged) VALUES (?,?,?,?)').run(c.id, req.user.id, body.slice(0, 2000), flagged).lastInsertRowid;
    db.prepare("UPDATE conversations SET last_message_at=datetime('now') WHERE id=?").run(c.id);
    return id;
  });
  const mid = tx();
  const other = c.buyer_id === req.user.id ? c.seller_id : c.buyer_id;
  const notifBody = body.startsWith('/chat-media/') ? '📷 صورة' : body.slice(0, 120);
  notify(other, 'message', `رسالة جديدة من ${req.user.name}`, notifBody, `/chat/${c.id}`);
  res.status(201).json({ id: mid });
});

// ---------- offers ----------
app.post('/api/listings/:id/offers', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.status !== 'active') return res.status(400).json({ error: 'listing not active' });
  if (l.user_id === req.user.id) return res.status(400).json({ error: 'cannot offer on your own listing' });
  if (l.listing_type === 'donate') return res.status(400).json({ error: 'symbolic price is fixed, no offers' });
  if (l.listing_type === 'rent') return res.status(400).json({ error: 'rentals use rent requests with a proposed rate' });
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return res.status(400).json({ error: 'invalid amount' });
  const pending = db.prepare("SELECT 1 FROM offers WHERE listing_id=? AND buyer_id=? AND status='pending'").get(l.id, req.user.id);
  if (pending) return res.status(409).json({ error: 'you already have a pending offer' });
  // ensure a conversation exists so the offer appears in the chat thread
  db.prepare('INSERT OR IGNORE INTO conversations(listing_id,buyer_id,seller_id) VALUES (?,?,?)').run(l.id, req.user.id, l.user_id);
  const id = db.prepare('INSERT INTO offers(listing_id,buyer_id,seller_id,amount,note) VALUES (?,?,?,?,?)')
    .run(l.id, req.user.id, l.user_id, amount, String(req.body?.note || '').slice(0, 300)).lastInsertRowid;
  notify(l.user_id, 'offer', `عرض جديد على «${l.title}»`, `${req.user.name} عرض ${amount.toLocaleString('ar-EG')} ج.م`, '/my/offers');
  res.status(201).json({ id });
});

app.get('/api/my/offers', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT o.*, l.title AS listing_title, l.price AS listing_price, l.status AS listing_status
    FROM offers o JOIN listings l ON l.id=o.listing_id
    WHERE o.buyer_id=? OR o.seller_id=? ORDER BY o.id DESC`).all(req.user.id, req.user.id);
  res.json({
    offers: rows.map(o => ({
      ...o,
      role: o.buyer_id === req.user.id ? 'buyer' : 'seller',
      other_party: sellerSummary(o.buyer_id === req.user.id ? o.seller_id : o.buyer_id),
    }))
  });
});

app.post('/api/offers/:id/respond', auth, (req, res) => {
  const o = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  const action = req.body?.action;
  if (o.status !== 'pending') return res.status(400).json({ error: 'offer already answered' });

  if (action === 'withdraw') {
    if (o.buyer_id !== req.user.id) return res.status(403).json({ error: 'forbidden' });
    db.prepare("UPDATE offers SET status='withdrawn', responded_at=datetime('now') WHERE id=?").run(o.id);
    notify(o.seller_id, 'offer', 'عرض اتسحب', `${req.user.name} سحب عرضه على الإعلان`, '/my/offers');
    return res.json({ ok: true, status: 'withdrawn' });
  }
  // seller actions
  if (o.seller_id !== req.user.id) return res.status(403).json({ error: 'forbidden' });
  const offerListing = db.prepare('SELECT title FROM listings WHERE id=?').get(o.listing_id);
  if (action === 'accept') {
    const ls = db.prepare('SELECT status FROM listings WHERE id=?').get(o.listing_id);
    if (!ls || ls.status !== 'active') return res.status(409).json({ error: 'listing not active' });
    const tx = db.transaction(() => {
      db.prepare("UPDATE offers SET status='accepted', responded_at=datetime('now') WHERE id=?").run(o.id);
      db.prepare("UPDATE offers SET status='declined', responded_at=datetime('now') WHERE listing_id=? AND status='pending' AND id!=?").run(o.listing_id, o.id);
      db.prepare("UPDATE listings SET status='sold', sold_at=datetime('now') WHERE id=?").run(o.listing_id);
      db.prepare('UPDATE users SET deals_completed=deals_completed+1 WHERE id IN (?,?)').run(o.seller_id, o.buyer_id);
    });
    tx();
    notify(o.buyer_id, 'deal', `عرضك اتقبل! 🎉`, `اتفقت على «${offerListing?.title}» بـ ${(o.counter_amount ?? o.amount).toLocaleString('ar-EG')} ج.م — اتقابلوا في مكان عام`, `/listing/${o.listing_id}`);
    return res.json({ ok: true, status: 'accepted', deal_price: o.counter_amount ?? o.amount });
  }
  if (action === 'decline') {
    db.prepare("UPDATE offers SET status='declined', responded_at=datetime('now') WHERE id=?").run(o.id);
    notify(o.buyer_id, 'offer', 'عرضك اترفض', `البائع رفض عرضك على «${offerListing?.title}»`, `/listing/${o.listing_id}`);
    return res.json({ ok: true, status: 'declined' });
  }
  if (action === 'counter') {
    const counter = Number(req.body?.counter_amount);
    if (!Number.isFinite(counter) || counter <= 0 || counter > 1e9) return res.status(400).json({ error: 'invalid counter' });
    const tx = db.transaction(() => {
      db.prepare("UPDATE offers SET status='countered', counter_amount=?, responded_at=datetime('now') WHERE id=?").run(counter, o.id);
      db.prepare('INSERT INTO offers(listing_id,buyer_id,seller_id,amount,note) VALUES (?,?,?,?,?)')
        .run(o.listing_id, o.buyer_id, o.seller_id, counter, 'عرض مضاد من البائع');
    });
    tx();
    const newId = db.prepare('SELECT id FROM offers WHERE listing_id=? ORDER BY id DESC LIMIT 1').get(o.listing_id).id;
    notify(o.buyer_id, 'offer', 'البائع فاصل 🔄', `عرض مضاد على «${offerListing?.title}»: ${counter.toLocaleString('ar-EG')} ج.م`, '/my/offers');
    return res.json({ ok: true, status: 'countered', new_offer_id: newId });
  }
  res.status(400).json({ error: 'unknown action' });
});

// ---------- ratings ----------
app.post('/api/ratings', auth, (req, res) => {
  const { ratee_id, listing_id, stars, comment } = req.body || {};
  const s = Number(stars);
  if (!ratee_id || !listing_id || !(s >= 1 && s <= 5)) return res.status(400).json({ error: 'invalid rating' });
  if (Number(ratee_id) === req.user.id) return res.status(400).json({ error: 'cannot rate yourself' });
  // red-team: only people who actually dealt with each other on that listing can rate (blocks drive-by fake reviews and review bombing)
  {
    const lid = Number(listing_id), rid = Number(ratee_id);
    const dealt = db.prepare(`SELECT 1 FROM conversations WHERE listing_id=? AND ((buyer_id=? AND seller_id=?) OR (buyer_id=? AND seller_id=?)) LIMIT 1`).get(lid, req.user.id, rid, rid, req.user.id)
      || db.prepare(`SELECT 1 FROM offers WHERE listing_id=? AND ((buyer_id=? AND seller_id=?) OR (buyer_id=? AND seller_id=?)) LIMIT 1`).get(lid, req.user.id, rid, rid, req.user.id);
    if (!dealt) return res.status(403).json({ error: 'no dealings with this user on this listing' });
  }
  try {
    db.prepare('INSERT INTO ratings(rater_id,ratee_id,listing_id,stars,comment) VALUES (?,?,?,?,?)')
      .run(req.user.id, Number(ratee_id), Number(listing_id), s, String(comment || '').slice(0, 500));
    res.status(201).json({ ok: true });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'already rated' });
    throw e;
  }
});

app.get('/api/users/:id/ratings', (req, res) => {
  const rows = db.prepare(`
    SELECT r.stars, r.comment, r.created_at, u.name AS rater_name
    FROM ratings r JOIN users u ON u.id=r.rater_id WHERE r.ratee_id=? ORDER BY r.id DESC LIMIT 50`).all(req.params.id);
  res.json({ ratings: rows, summary: sellerSummary(Number(req.params.id)) });
});

// ---------- reports ----------
app.post('/api/reports', auth, (req, res) => {
  const recentReports = db.prepare("SELECT COUNT(*) c FROM reports WHERE reporter_id=? AND created_at > datetime('now','-1 hour')").get(req.user.id).c;
  if (!RL_OFF && recentReports >= 5) return res.status(429).json({ error: 'rate limited', retry: 'ساعة واحدة' });
  const { listing_id, reported_user_id, reason, details } = req.body || {};
  if (!reason) return res.status(400).json({ error: 'reason required' });
  if (!listing_id && !reported_user_id) return res.status(400).json({ error: 'target required' });
  if ((listing_id && !db.prepare('SELECT 1 FROM listings WHERE id=?').get(Number(listing_id))) || (reported_user_id && !db.prepare('SELECT 1 FROM users WHERE id=?').get(Number(reported_user_id))))
    return res.status(404).json({ error: 'target not found' });
  if (reported_user_id && Number(reported_user_id) === req.user.id) return res.status(400).json({ error: 'cannot report yourself' });
  if (db.prepare("SELECT 1 FROM reports WHERE reporter_id=? AND IFNULL(listing_id,0)=? AND IFNULL(reported_user_id,0)=? AND reason=? AND status='open'").get(req.user.id, Number(listing_id) || 0, Number(reported_user_id) || 0, String(reason).slice(0, 100)))
    return res.status(409).json({ error: 'already reported' });
  const id = db.prepare('INSERT INTO reports(reporter_id,listing_id,reported_user_id,reason,details) VALUES (?,?,?,?,?)')
    .run(req.user.id, listing_id || null, reported_user_id || null, String(reason).slice(0, 100), String(details || '').slice(0, 1000)).lastInsertRowid;
  // auto-hide: 3 open reports from 3 different accounts (each at least 24h old, none of them the seller). Seller is told, admin can restore.
  if (listing_id) {
    const L = db.prepare('SELECT id, user_id, title, status FROM listings WHERE id=?').get(Number(listing_id));
    if (L && L.status === 'active' && !db.prepare('SELECT is_admin FROM users WHERE id=?').get(L.user_id)?.is_admin) {
      const n = db.prepare(`SELECT COUNT(DISTINCT r.reporter_id) c FROM reports r JOIN users u ON u.id=r.reporter_id
        WHERE r.listing_id=? AND r.status='open' AND r.reporter_id<>? AND u.created_at <= datetime('now','-1 day')`).get(L.id, L.user_id).c;
      if (n >= 3) {
        db.prepare("UPDATE listings SET status='hidden' WHERE id=? AND status='active'").run(L.id);
        notify(L.user_id, 'moderation', 'إعلانك اتخفى للمراجعة', `«${L.title}» — وصلنا عنه أكتر من بلاغ. الإدارة هتراجعه وترجّعه لو مفيش مشكلة`, '/my/listings');
      }
    }
  }
  res.status(201).json({ id });
});

// ---------- saved searches ----------
app.post('/api/saved-searches', auth, (req, res) => {
  const { label, query } = req.body || {};
  if (!label) return res.status(400).json({ error: 'label required' });
  const id = db.prepare('INSERT INTO saved_searches(user_id,label,query) VALUES (?,?,?)')
    .run(req.user.id, String(label).slice(0, 80), JSON.stringify(query || {})).lastInsertRowid;
  res.status(201).json({ id });
});
app.get('/api/my/saved-searches', auth, (req, res) => {
  res.json({ searches: db.prepare('SELECT * FROM saved_searches WHERE user_id=? ORDER BY id DESC').all(req.user.id) });
});
app.delete('/api/saved-searches/:id', auth, (req, res) => {
  db.prepare('DELETE FROM saved_searches WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- notifications ----------
app.get('/api/my/notifications', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.user.id);
  const unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.user.id).c;
  res.json({ notifications: rows, unread });
});
app.post('/api/my/notifications/read', auth, (req, res) => {
  if (req.body?.id) db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE id=? AND user_id=?").run(req.body.id, req.user.id);
  else db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").run(req.user.id);
  res.json({ ok: true });
});

// ---------- wanted posts (اطلبها — reverse marketplace) ----------
app.get('/api/wanted', (req, res) => {
  const { q, category } = req.query;
  const where = ["w.status='open'"];
  const params = [];
  if (q) { where.push('(w.title LIKE ? OR w.description LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (category) { where.push('w.category_id=?'); params.push(Number(category)); }
  const rows = db.prepare(`
    SELECT w.*, c.name_ar AS category_name, c.icon AS category_icon, u.name AS user_name
    FROM wanted_posts w JOIN categories c ON c.id=w.category_id JOIN users u ON u.id=w.user_id
    WHERE ${where.join(' AND ')} ORDER BY w.id DESC LIMIT 100`).all(...params);
  res.json({ posts: rows });
});

app.post('/api/wanted', auth, (req, res) => {
  const { title, category_id, max_budget, governorate, description } = req.body || {};
  if (!title || String(title).trim().length < 3 || String(title).trim().length > 120) return res.status(400).json({ error: 'title must be 3-120 characters' });
  if (!category_id || !db.prepare('SELECT 1 FROM categories WHERE id=?').get(Number(category_id))) return res.status(400).json({ error: 'category required' });
  const id = db.prepare('INSERT INTO wanted_posts(user_id,title,category_id,max_budget,governorate,description) VALUES (?,?,?,?,?,?)')
    .run(req.user.id, String(title).trim(), Number(category_id), Number(max_budget) || 0, governorate || '', String(description || '').slice(0, 1000)).lastInsertRowid;
  res.status(201).json({ id });
});

app.get('/api/my/wanted', auth, (req, res) => {
  const rows = db.prepare(`SELECT w.*, c.name_ar AS category_name, c.icon AS category_icon FROM wanted_posts w JOIN categories c ON c.id=w.category_id WHERE w.user_id=? ORDER BY w.id DESC`).all(req.user.id);
  res.json({ posts: rows });
});

app.post('/api/wanted/:id/close', auth, (req, res) => {
  const w = db.prepare('SELECT * FROM wanted_posts WHERE id=?').get(req.params.id);
  if (!w) return res.status(404).json({ error: 'not found' });
  if (w.user_id !== req.user.id) return res.status(403).json({ error: 'forbidden' });
  db.prepare("UPDATE wanted_posts SET status=? WHERE id=?").run(w.status === 'open' ? 'closed' : 'open', w.id);
  res.json({ ok: true });
});

app.delete('/api/wanted/:id', auth, (req, res) => {
  const w = db.prepare('SELECT * FROM wanted_posts WHERE id=?').get(req.params.id);
  if (!w) return res.status(404).json({ error: 'not found' });
  if (w.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  db.prepare('DELETE FROM wanted_posts WHERE id=?').run(w.id);
  res.json({ ok: true });
});

app.post('/api/wanted/:id/offer', auth, (req, res) => {
  const w = db.prepare('SELECT * FROM wanted_posts WHERE id=?').get(req.params.id);
  if (!w || w.status !== 'open') return res.status(404).json({ error: 'not found' });
  const listing = db.prepare('SELECT * FROM listings WHERE id=?').get(Number(req.body?.listing_id));
  if (!listing) return res.status(404).json({ error: 'listing not found' });
  if (listing.user_id !== req.user.id) return res.status(403).json({ error: 'not your listing' });
  if (listing.status !== 'active') return res.status(400).json({ error: 'listing not active' });
  if (w.max_budget > 0 && listing.price > w.max_budget) {
    notify(w.user_id, 'wanted', 'عرض على طلبك — فوق الميزانية', `${req.user.name} عرض «${listing.title}» (${listing.price.toLocaleString('ar-EG')} ج.م) على طلبك «${w.title}»`, `/listing/${listing.id}`);
  } else {
    notify(w.user_id, 'wanted', 'حد عرض عليك حاجة طلبتها 🎯', `«${listing.title}» بـ ${listing.price.toLocaleString('ar-EG')} ج.م من ${req.user.name}`, `/listing/${listing.id}`);
  }
  res.json({ ok: true });
});

// ---------- admin ----------
// Owner analytics: 30-day daily series, marketplace funnel, geography and moderation load. Aggregates only, no personal data.
app.get('/api/admin/analytics', auth, adminOnly, (req, res) => {
  const days = Math.min(90, Math.max(7, parseInt(req.query.days, 10) || 30));
  const series = (table) => {
    const first = cairoDay(-(days - 1)); const m = {};
    for (const r of db.prepare(`SELECT created_at FROM ${table} WHERE date(created_at) >= ?`).all(new Date(Date.parse(first) - 864e5).toISOString().slice(0, 10))) { const c = cairoParts(r.created_at); if (c) m[c.day] = (m[c.day] || 0) + 1; }
    const out = [];
    for (let i = days - 1; i >= 0; i--) { const d = cairoDay(-i); out.push({ d, n: m[d] || 0 }); }
    return out;
  };
  const one = (sql) => db.prepare(sql).get().c;
  const listings = one('SELECT COUNT(*) c FROM listings'), withChat = one('SELECT COUNT(DISTINCT listing_id) c FROM conversations');
  const withOffer = one('SELECT COUNT(DISTINCT listing_id) c FROM offers'), sold = one("SELECT COUNT(*) c FROM listings WHERE status='sold'");
  const gov = db.prepare("SELECT governorate g, COUNT(*) n FROM listings WHERE status='active' AND governorate<>'' GROUP BY g ORDER BY n DESC LIMIT 8").all();
  const resolved = db.prepare("SELECT AVG((julianday(resolved_at)-julianday(created_at))*24) h FROM reports WHERE resolved_at IS NOT NULL").get().h;
  // naive 7-day forecast: mean of the last 7 days of new listings (moving average)
  const statusMix = db.prepare("SELECT status s, COUNT(*) n FROM listings GROUP BY status ORDER BY n DESC").all();
  const byCategory = db.prepare("SELECT c.name_ar cat, COUNT(l.id) n FROM categories c JOIN listings l ON l.category_id=c.id AND l.status='active' GROUP BY c.id ORDER BY n DESC LIMIT 8").all();
  const heat = Array.from({ length: 7 }, () => Array(6).fill(0));
  { const first = cairoDay(-(days - 1)); for (const r of db.prepare('SELECT created_at FROM messages WHERE date(created_at) >= ?').all(new Date(Date.parse(first) - 864e5).toISOString().slice(0, 10))) { const c = cairoParts(r.created_at); if (c && c.day >= first && c.day <= cairoDay()) heat[c.w][Math.floor(c.h / 4)] += 1; } }
  const topViewed = db.prepare("SELECT title, views n FROM listings WHERE status='active' ORDER BY views DESC, id DESC LIMIT 5").all();
  const k = (v) => v >= 1000 ? (v / 1000) + 'k' : String(v); const edges = [0, 500, 2000, 5000, 20000, 100000, Infinity]; const priceBuckets = edges.slice(0, -1).map((lo, i) => ({ lo, hi: edges[i + 1], n: 0 }));
  for (const r of db.prepare("SELECT price FROM listings WHERE status='active'").all()) { const b = priceBuckets.find(x => r.price >= x.lo && r.price < x.hi); if (b) b.n++; }
  const ls = series('listings'); const last7 = ls.slice(-7).reduce((a, x) => a + x.n, 0);
  res.json({
    days, new_users: series('users'), new_listings: ls, new_messages: series('messages'),
    funnel: { listings, with_chat: withChat, with_offer: withOffer, sold },
    by_governorate: gov,
    status_mix: statusMix, by_category: byCategory, heatmap: heat, top_viewed: topViewed,
    price_buckets: priceBuckets.map(b => ({ label: (b.hi === Infinity ? k(b.lo) + '+' : k(b.lo) + '-' + k(b.hi)), n: b.n })),
    moderation: { open_reports: one("SELECT COUNT(*) c FROM reports WHERE status='open'"), avg_resolve_hours: resolved === null ? null : Math.round(resolved * 10) / 10, suspended: one('SELECT COUNT(*) c FROM users WHERE suspended=1') },
    forecast: { listings_next_7d: Math.round(last7), method: '7-day moving average' },
  });
});

app.get('/api/admin/stats', auth, adminOnly, (req, res) => {
  const one = (sql) => db.prepare(sql).get().c;
  res.json({
    users: one('SELECT COUNT(*) c FROM users'),
    listings_active: one("SELECT COUNT(*) c FROM listings WHERE status='active'"),
    listings_sold: one("SELECT COUNT(*) c FROM listings WHERE status='sold'"),
    reports_open: one("SELECT COUNT(*) c FROM reports WHERE status='open'"),
    flagged_open: one('SELECT COUNT(*) c FROM messages WHERE flagged=1'),
    offers_pending: one("SELECT COUNT(*) c FROM offers WHERE status='pending'"),
    messages: one('SELECT COUNT(*) c FROM messages'),
    users_7d: one("SELECT COUNT(*) c FROM users WHERE created_at >= datetime('now','-7 days')"),
    listings_7d: one("SELECT COUNT(*) c FROM listings WHERE created_at >= datetime('now','-7 days')"),
    listings_hidden: one("SELECT COUNT(*) c FROM listings WHERE status IN ('hidden','rejected')"),
    verified_users: one('SELECT COUNT(*) c FROM users WHERE verified=1'),
    by_category: db.prepare("SELECT c.name_ar, c.slug, COUNT(l.id) n FROM categories c LEFT JOIN listings l ON l.category_id=c.id AND l.status='active' GROUP BY c.id ORDER BY n DESC").all(),
    latest_listings: db.prepare('SELECT * FROM listings ORDER BY id DESC LIMIT 8').all().map(l => listingCard(l)),
  });
});

app.get('/api/admin/reports', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`
    SELECT r.*, u.name AS reporter_name, l.title AS listing_title, ru.name AS reported_user_name,
      (SELECT COUNT(*) FROM reports r2 WHERE r2.status='open' AND ((r.listing_id IS NOT NULL AND r2.listing_id=r.listing_id) OR (r.listing_id IS NULL AND r2.reported_user_id=r.reported_user_id))) AS open_count
    FROM reports r
    JOIN users u ON u.id=r.reporter_id
    LEFT JOIN listings l ON l.id=r.listing_id
    LEFT JOIN users ru ON ru.id=r.reported_user_id
    ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, CASE r.status WHEN 'open' THEN -open_count ELSE 0 END, CASE r.status WHEN 'open' THEN r.id ELSE -r.id END`).all();
  res.json({ reports: rows });
});

app.post('/api/admin/reports/:id/resolve', auth, adminOnly, (req, res) => {
  const status = req.body?.status === 'dismissed' ? 'dismissed' : 'resolved';
  db.prepare("UPDATE reports SET status=?, resolved_at=datetime('now') WHERE id=?").run(status, req.params.id);
  audit(req.user.id, 'report_' + status, 'report', Number(req.params.id));
  const rep = db.prepare('SELECT reporter_id, reason FROM reports WHERE id=?').get(req.params.id);
  if (rep) notify(rep.reporter_id, 'report', status === 'resolved' ? 'بلاغك اتحل ✅' : 'بلاغك اتراجع واتقفل', `بخصوص: ${rep.reason}`, '');
  res.json({ ok: true, status });
});

// Moderation queue: chat messages the safety scanner flagged.
app.get('/api/admin/flagged-messages', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, substr(m.body,1,160) AS excerpt, m.created_at,
           u.id AS sender_id, u.name AS sender_name,
           l.id AS listing_id, l.title AS listing_title
    FROM messages m
    JOIN conversations c ON c.id=m.conversation_id
    JOIN users u ON u.id=m.sender_id
    LEFT JOIN listings l ON l.id=c.listing_id
    WHERE m.flagged=1
    ORDER BY m.id DESC LIMIT 100`).all();
  res.json({ flagged: rows });
});

app.post('/api/admin/messages/:id/clear-flag', auth, adminOnly, (req, res) => {
  const r = db.prepare('UPDATE messages SET flagged=0 WHERE id=? AND flagged=1').run(Number(req.params.id) || 0);
  if (!r.changes) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

app.delete('/api/admin/messages/:id', auth, adminOnly, (req, res) => {
  const r = db.prepare('DELETE FROM messages WHERE id=? AND flagged=1').run(Number(req.params.id) || 0);
  if (!r.changes) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

app.get('/api/admin/listings', auth, adminOnly, (req, res) => {
  const rows = db.prepare('SELECT * FROM listings ORDER BY id DESC LIMIT 300').all();
  res.json({ listings: rows.map(l => listingCard(l)) });
});

app.post('/api/admin/listings/:id/status', auth, adminOnly, (req, res) => {
  const s = req.body?.status;
  if (!['active', 'hidden', 'rejected', 'sold'].includes(s)) return res.status(400).json({ error: 'bad status' });
  db.prepare('UPDATE listings SET status=? WHERE id=?').run(s, req.params.id);
  audit(req.user.id, 'listing_' + s, 'listing', Number(req.params.id));
  const own = db.prepare('SELECT user_id, title FROM listings WHERE id=?').get(req.params.id);
  if (own && (s === 'hidden' || s === 'rejected')) {
    notify(own.user_id, 'moderation', s === 'hidden' ? 'إعلانك اتخفى للمراجعة' : 'إعلانك اترفض', `«${own.title}» — راجع قواعد النشر ونصايح الأمان`, '/my/listings');
  }
  res.json({ ok: true });
});

app.post('/api/admin/listings/bulk-status', auth, adminOnly, (req, res) => {
  const { ids, status } = req.body || {};
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(Number.isInteger)) return res.status(400).json({ error: 'bad ids' });
  if (!['active', 'hidden', 'rejected'].includes(status)) return res.status(400).json({ error: 'bad status' });
  const up = db.prepare('UPDATE listings SET status=? WHERE id=?');
  let n = 0;
  db.transaction(() => { for (const id of ids) { n += up.run(status, id).changes; audit(req.user.id, 'listing_' + status, 'listing', id, 'bulk'); } })();
  res.json({ ok: true, changed: n });
});

app.post('/api/admin/users/:id/suspend', auth, adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare('SELECT id,is_admin FROM users WHERE id=?').get(id);
  if (!u) return res.status(404).json({ error: 'not found' });
  if (u.is_admin || id === req.user.id) return res.status(400).json({ error: 'cannot suspend admin' });
  const on = req.body?.suspended ? 1 : 0;
  const reason = String(req.body?.reason || '').slice(0, 200);
  db.prepare('UPDATE users SET suspended=?, suspend_reason=? WHERE id=?').run(on, on ? reason : '', id);
  audit(req.user.id, on ? 'user_suspend' : 'user_unsuspend', 'user', id, reason);
  if (on) notify(id, 'moderation', 'حسابك اتوقف مؤقتاً', reason || 'راجع قواعد النشر ونصايح الأمان', '/safety');
  res.json({ ok: true, suspended: on });
});

app.get('/api/admin/audit', auth, adminOnly, (req, res) => {
  res.json({ log: db.prepare('SELECT a.*, u.name AS admin_name FROM audit_log a LEFT JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 100').all() });
});

app.get('/api/admin/users', auth, adminOnly, (req, res) => {
  const rows = db.prepare('SELECT id,name,phone,governorate,is_admin,suspended,suspend_reason,deals_completed,created_at FROM users ORDER BY id').all();
  res.json({ users: rows.map(u => ({ ...u, ...sellerSummary(u.id) })) });
});

// Owner CSV export. Cells starting with = + - @ are prefixed so Excel never runs them as formulas.
function csvCell(v) {
  let x = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(x)) x = "'" + x;
  return '"' + x.replace(/"/g, '""') + '"';
}
app.get('/api/admin/export/:what.csv', auth, adminOnly, (req, res) => {
  const q = {
    listings: 'SELECT id,title,price,status,governorate,views,created_at FROM listings ORDER BY id',
    users: 'SELECT id,name,governorate,verified,suspended,deals_completed,created_at FROM users ORDER BY id',
    reports: 'SELECT id,listing_id,reported_user_id,reason,status,created_at,resolved_at FROM reports ORDER BY id',
  }[req.params.what];
  if (!q) return res.status(404).json({ error: 'unknown export' });
  const rows = db.prepare(q).all();
  const head = rows.length ? Object.keys(rows[0]) : [];
  const body = rows.map(r => head.map(h => csvCell(r[h])).join(',')).join('\r\n');
  audit(req.user.id, 'export_' + req.params.what, 'export', 0, rows.length + ' rows');
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="souq-${req.params.what}.csv"`);
  res.send('\ufeff' + head.join(',') + '\r\n' + body);
});

app.post('/api/admin/rental-sweep', auth, adminOnly, (req, res) => {
  res.json({ ok: true, reminded: rentalSweep(), stale_reminded: staleSweep() });
});

// مسح بيانات العرض — نفس نمط باقي التطبيقات: أدمن فقط، عبارة مكتوبة، ونسخة أمان قبل المسح
const DEMO_PHRASE = 'امسح البيانات التجريبية';
const DEMO_TABLES = ['listing_images', 'favorites', 'messages', 'offers', 'ratings', 'reports', 'saved_searches', 'blocks', 'notifications', 'price_history', 'listing_views', 'search_terms', 'wanted_posts', 'rent_requests', 'conversations', 'listings'];
app.get('/api/admin/demo/status', auth, adminOnly, (req, res) => {
  const counts = {};
  for (const t of DEMO_TABLES) counts[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
  res.json({ phrase: DEMO_PHRASE, counts, keeps: 'الحسابات، الأقسام، الإعدادات' });
});
app.post('/api/admin/demo/clear', auth, adminOnly, (req, res) => {
  if (String((req.body || {}).confirm || '').trim() !== DEMO_PHRASE) return res.status(400).json({ error: 'confirm_required', confirm_with: DEMO_PHRASE });
  let bk = '';
  try {
    const dir = path.join(ROOT, 'data', 'backups'); fs.mkdirSync(dir, { recursive: true });
    bk = path.join(dir, 'predemo-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
    db.exec(`VACUUM INTO '${bk.replace(/'/g, "''")}'`);
    const removed = {};
    db.exec('BEGIN');
    for (const t of DEMO_TABLES) { const n = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; if (n) { db.exec(`DELETE FROM ${t}`); removed[t] = n; } }
    db.exec('COMMIT');
    setSetting('demo_cleared', '1');
    // شريط الإعلان التجريبي اللي جه مع بيانات العرض بيتشال مع المسح (أي إعلان كتبه الأدمن بنفسه بيفضل)
    if (/تجريب|وهمي|demo/i.test(String(getSetting('announcement') || ''))) setSetting('announcement', '');
    res.json({ ok: true, backup: path.basename(bk), removed });
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    res.status(500).json({ error: 'clear_failed' });
  }
});

app.post('/api/admin/settings', auth, adminOnly, (req, res) => {
  const { store_name, announcement, featured_price } = req.body || {};
  if ((store_name !== undefined && (typeof store_name !== 'string' || store_name.length > 80)) || (announcement !== undefined && (typeof announcement !== 'string' || announcement.length > 300)) ||
      (featured_price !== undefined && !(Number.isFinite(Number(featured_price)) && Number(featured_price) >= 0 && Number(featured_price) <= 100000)))
    return res.status(400).json({ error: 'invalid settings' });
  if (store_name !== undefined) setSetting('store_name', store_name);
  if (announcement !== undefined) setSetting('announcement', announcement);
  if (featured_price !== undefined) setSetting('featured_price', featured_price);
  res.json({ ok: true });
});

// ---------- static ----------
// private chat media: only the two participants of a conversation containing that media may fetch it
app.get('/chat-media/:name', auth, (req, res) => {
  const name = String(req.params.name || '');
  if (!/^img-[a-z0-9-]+\.(png|jpe?g|webp|gif)$/.test(name)) return res.status(404).json({ error: 'not found' });
  const path2 = '/chat-media/' + name;
  const row = db.prepare(`SELECT c.buyer_id, c.seller_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.body=? LIMIT 1`).get(path2);
  if (!row) return res.status(404).json({ error: 'not found' });
  if (row.buyer_id !== req.user.id && row.seller_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(CHAT_MEDIA_DIR, name));
});

app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d' }));
// third-party license notices (LGPL for libvips inside sharp): public, plain text
app.get('/notices', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain; charset=utf-8');
  res.sendFile(path.join(ROOT, 'THIRD-PARTY-NOTICES.txt'));
});
const distDir = path.join(ROOT, 'web', 'dist');
if (fs.existsSync(distDir)) {
  // hashed build assets can be cached forever; index.html must always revalidate
  app.use(express.static(distDir, { setHeaders: (res, filePath) => {
    if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
  } }));
  app.get(/^\/(?!api|uploads).*/, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(distDir, 'index.html')); });
}

const server = app.listen(PORT, () => console.log(`Souq Mostamal running on http://localhost:${PORT}`));
// slow-client (slowloris) limits: a client has 15 s to send headers and 60 s to finish a request
server.headersTimeout = 15000; server.requestTimeout = 60000; server.keepAliveTimeout = 5000; server.maxHeadersCount = 60;
