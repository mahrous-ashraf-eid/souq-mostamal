import compression from 'compression';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import db, { hashToken, ROOT, UPLOADS_DIR, CHAT_MEDIA_DIR, getSetting, setSetting, notify, NOTIFY_GROUPS, scanScam, scanChat, hashPin, hashPinAsync, verifyPin, verifyPinAsync, scryptCallCount } from './db.js';
import { seed, GOVERNORATES, CATEGORIES, CONDITIONS } from './seed.js';
import { demoData } from './demo-guard.js';
import { meiliEnabled, searchIds } from './search/meili.js';
import { buildLexicon, expand, asciiDigits, closest } from './search/lexicon.js';
import { searchClause, ftsPhrase, ftsGroup, FTS_MIN } from './search.js';
// One constant, for exact arithmetic on money: a rental total has to be its rate times its periods, and
// rounding in pounds instead of piastres is what made the stored total disagree with its own columns.
import { MINOR_PER_EGP, isWholePaisa } from './money.js';
import { saveDataUrlImage, saveImageBuffer, encodeImageBuffer, writeEncodedImage, sanitizeDataUrl, sanitizeImageList, uploadRateOk, isHeifContainer, isBusyError, UPLOAD_MAX_BYTES, MAX_UPLOAD_TOTAL_BYTES } from './svg.js';
import { recordMedia, mediaRow, ownsMedia, canReadMedia, checkUploadedImagePath, fileBytes, fileChecksum, dataUrlBytes, overQuota, quotaBody } from './media.js';
import { RENT_CATEGORIES } from './rent-policy.js';
import { num, egp } from './format.js';
import busboy from 'busboy';
import { smsConfigured, sendResetCode } from './sms.js';
import { messenger } from './messaging.js';
import { createDbSpendStore } from './spend-store.js';
import { generateSecret, verify as verifyTotp, otpauthUrl } from './totp.js';
// Payments: the provider client and the settlement rules. Nothing here creates an intention yet - the
// owner has not decided what is paid for or at what price - but the webhook is mounted, because the two
// guards it carries (the amount comparison and the transaction-id idempotency) are the part that has to
// be right BEFORE the first real pound moves, not after.
import { paymobConfig } from './payments/paymob.js';
import { settleTransaction } from './payments/settle.js';

// the spend counters are rows in the database, so a restart does not reset the ceiling
messenger.wallet.useStore(createDbSpendStore(db));

// The last code that left the server, and anything the wallet wants an owner to see. Kept small on
// purpose: the counters live in messaging.js, this is just the window onto them.
let lastCodeSend = null;
function noteSend(sent) {
  lastCodeSend = {
    at: new Date().toISOString(), delivered: !!sent.delivered, channel: sent.channel || null,
    fallback: !!sent.fallback, channel_broken: sent.channelBroken || null,
    tried: (sent.tried || []).map((t) => ({ channel: t.channel, kind: t.kind || (t.skipped ? 'skipped' : null) })),
  };
  if (sent.channelBroken) console.warn(`[messaging] the ${sent.channelBroken === 'billing' ? 'WhatsApp billing' : sent.channelBroken} path failed; codes are on SMS`);
  return sent;
}
import { addClient, removeClient, replay, frameOf, publish, clientCount } from './events.js';
import { setDeviceResolver, pushConfigured } from './push.js';
import { guard as prodGuard } from '../security/prod-guard.mjs';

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

// P0 fix: the production guard was written but never called. It runs here — after the demo-data
// refusal above and before any route is mounted — so a production boot stops on missing or demo
// admin credentials instead of serving traffic with them.
prodGuard([
  { name: 'SOUQ_ADMIN_PHONE', minLength: 11, why: 'set the first admin phone before production.' },
  { name: 'SOUQ_ADMIN_PIN', minLength: 6, why: 'the first admin PIN must not be a demo value.' },
]);

const PAGE_SIZE = 24;
const RENT_PERIODS = ['day', 'week', 'month'];
// The list is served in /api/meta so the form can hide the option, enforced here because a hidden
// button is not a rule, and imported by the seed so the demo data cannot contradict it.
// M74: symbolic-price donation listings (dignity: the receiver pays a token amount, it is not charity)
// Every threshold is an env knob so the policy can move without a code change (and so tests can drive it).
const envNumber = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};
const DONATE_MAX = envNumber('SOUQ_DONATE_MAX', 100);                     // absolute ceiling in EGP
const DONATE_MARKET_RATIO = envNumber('SOUQ_DONATE_MARKET_RATIO', 0.1);    // ...and at most 10% of the category median
const DONATE_MARKET_SAMPLE = envNumber('SOUQ_DONATE_MARKET_SAMPLE', 5);   // only compare once the category has this many priced listings
const DONATE_MARKET_MIN_MEDIAN = envNumber('SOUQ_DONATE_MARKET_MIN_MEDIAN', 500); // ...and only where 10% is still real money
const DONATE_MIN_AGE_DAYS = envNumber('SOUQ_DONATE_MIN_AGE_DAYS', 3);     // account age before a symbolic listing is allowed
// read per request, not once at boot: an admin can move the policy from the settings screen without a
// restart (the env value stays the floor when no setting was ever written)
function donateMinAgeDays() {
  const raw = getSetting('donate_min_age_days', '');
  if (raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return envNumber('SOUQ_DONATE_MIN_AGE_DAYS', DONATE_MIN_AGE_DAYS);
}
const DONATE_ACTIVE_CAP = envNumber('SOUQ_DONATE_ACTIVE_CAP', 3);         // live symbolic listings per user
const app = express();
app.disable('x-powered-by');

app.use(compression({
  // the live channel is a stream: compressing it buffers events until the socket closes
  filter: (req, res) => (String(res.getHeader('Content-Type') || '').startsWith('text/event-stream') ? false : compression.filter(req, res)),
}));
// SOUQ_TRUST_PROXY=1 behind one reverse proxy, so req.ip is the real client. A number is a hop count; Express treats the STRING "1" as an
// address list, which silently never trusted the proxy header. Numbers become real numbers, 'true' is refused (it trusts spoofed headers).
// The default is no trust at all, which is the only safe default: with a proxy header trusted and no proxy in front, any client picks
// its own req.ip and the per-IP counters below stop counting. Unset, "0" and "false" all mean "trust nothing"; anything that is not a
// hop count or one of Express's named ranges stops the server at startup instead of being guessed at.
const TRUST_PROXY = (() => {
  const raw = String(process.env.SOUQ_TRUST_PROXY ?? '').trim();
  if (raw === '' || raw === '0' || raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (['loopback', 'linklocal', 'uniquelocal'].includes(raw)) return raw;
  throw new Error(`SOUQ_TRUST_PROXY=${raw} is not a hop count, loopback, linklocal, uniquelocal, 0 or false`);
})();
app.set('trust proxy', TRUST_PROXY);
app.disable('x-powered-by');
// Body size: small by default (an anonymous 20 MB JSON body is a cheap way to eat memory); only listing create/edit carry photos.
const keepRaw = (req, _res, buf) => { if (req.path === '/api/whatsapp/webhook') req.rawBody = Buffer.from(buf); };
const jsonSmall = express.json({ limit: '200kb', verify: keepRaw }), jsonBig = express.json({ limit: '15mb', verify: keepRaw }); // 15mb of base64 is ~11.2MB of bytes, above the 10MB image cap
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

// P0 fix: one global per-IP ceiling across /api, on top of the per-action limits further down.
// The per-action limits stop abuse of a single endpoint; nothing stopped a client from walking
// every endpoint. The web app polls chat every 5s and notifications every 20s, which stays far
// under the default 600 requests/minute; tune with SOUQ_API_LIMIT / SOUQ_API_WINDOW_MS.
const API_WINDOW_MS = Number(process.env.SOUQ_API_WINDOW_MS) || 60000;
const API_MAX = Number(process.env.SOUQ_API_LIMIT) || 600;
const apiHits = new Map();
function apiRateLimit(req, res, next) {
  if (RL_OFF || !req.path.startsWith('/api/')) return next();
  const now = Date.now();
  const key = req.ip || 'anon';
  let r = apiHits.get(key);
  if (!r || r.reset <= now) { r = { count: 0, reset: now + API_WINDOW_MS }; apiHits.set(key, r); }
  r.count += 1;
  if (r.count > API_MAX) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((r.reset - now) / 1000))));
    return res.status(429).json({ error: 'rate limited', retry: 'استنى دقيقة وجرّب تاني' });
  }
  return next();
}
setInterval(() => { const t = Date.now(); for (const [k, v] of apiHits) if (v.reset <= t) apiHits.delete(k); }, 60000).unref();
app.use(apiRateLimit);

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
      "default-src 'self'; script-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'");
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
  if (isNaN(d.getTime())) return null;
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
// Same token, no refusal: a public read that also serves the signed-in person. It exists so «which ads did I already
// offer on this request» can travel with the board instead of a second endpoint, and it never blocks a visitor.
function maybeAuth(req, _res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (token) {
    const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > datetime('now','-30 days')").get(hashToken(token));
    if (row) req.user = row;
  }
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
  const u = db.prepare('SELECT id,name,governorate,avatar,created_at,deals_completed,last_seen,hide_activity,verified FROM users WHERE id=?').get(userId);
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
    id: u.id, name: u.name, governorate: u.governorate, avatar: u.avatar || '',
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
    // the sale cycle the page is looking at, so a write can say which cycle it means
    sale_cycle: l.sale_cycle === undefined ? null : l.sale_cycle,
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

// One place that decides whether a 4-digit code is right, so the OTP login path and the PIN sign-up
// path can never drift apart. Returns { ok } or { ok:false, status, error }.
async function verifyOtpCode(phone, code) {
  const row = db.prepare('SELECT code_hash, expires_at, attempts FROM login_otps WHERE phone=?').get(phone);
  if (!row) { await verifyPinSlot(String(code), DUMMY_PIN_HASH); return { ok: false, status: 400, error: 'wrong code' }; }
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM login_otps WHERE phone=?').run(phone);
    await verifyPinSlot(String(code), DUMMY_PIN_HASH);
    return { ok: false, status: 410, error: 'code expired, ask for a new one' };
  }
  if (row.attempts >= OTP_MAX_ATTEMPTS) {
    db.prepare('DELETE FROM login_otps WHERE phone=?').run(phone);
    await verifyPinSlot(String(code), DUMMY_PIN_HASH);
    return { ok: false, status: 429, error: 'too many attempts, ask for a new code' };
  }
  if (!/^\d{4}$/.test(String(code)) || !await verifyPinSlot(String(code), row.code_hash)) {
    db.prepare('UPDATE login_otps SET attempts=attempts+1 WHERE phone=?').run(phone);
    if (row.attempts + 1 >= OTP_MAX_ATTEMPTS) db.prepare('DELETE FROM login_otps WHERE phone=?').run(phone);
    return { ok: false, status: 400, error: 'wrong code' };
  }
  // single use: the row goes before anything else can fail
  db.prepare('DELETE FROM login_otps WHERE phone=?').run(phone);
  return { ok: true };
}

app.post('/api/auth/register', async (req, res) => {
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
  // A phone number is the account identity, so signing up with one is a claim of ownership and has to
  // be proven before the account exists. The code comes from POST /api/auth/otp/start, exactly like
  // sign-in: same 10-minute life, same 5 attempts, same single use.
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : String(req.body?.code ?? '');
  if (!/^\d{4}$/.test(code)) {
    return res.status(400).json({ error: 'a code is required to prove the phone is yours', next: 'POST /api/auth/otp/start', fields: ['phone', 'code'] });
  }
  const proof = await verifyOtpCode(phone, code);
  if (!proof.ok) return res.status(proof.status).json({ error: proof.error });
  try {
    const id = db.prepare('INSERT INTO users(name,phone,pin,governorate) VALUES (?,?,?,?)').run(cleanName.slice(0, 60), phone, await hashPinSlot(pin), governorate || '').lastInsertRowid;
    const issued = issueSession(id, req.body?.device_id);
    const recovery_code = newRecoveryCode();
    db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(await hashPinSlot(normRC(recovery_code)), id);
    res.status(201).json({ ...issued, user: sellerSummary(id), recovery_code });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'phone already registered' });
    throw e;
  }
});

// login brute-force protection: 5 failed attempts per phone+IP per minute
const loginFails = new Map();
// A second counter, keyed by the address alone, so one address cannot walk through every phone number
// in the country one attempt at a time (the phone|IP counter above never fires when the phone changes).
// It counts FAILED attempts only: a cafe with twenty people signing in correctly in the same minute
// must not lock itself out, and a successful sign-in is not evidence of an attack. The real protection
// against burning the CPU is the hash slot above, not this counter.
const ipFails = new Map();
const IP_FAIL_LIMIT = Number(process.env.SOUQ_LOGIN_IP_LIMIT) || 30;
setInterval(() => { const t = Date.now(); for (const [k, v] of ipFails) if (v.reset < t) ipFails.delete(k); }, 60000).unref();
setInterval(() => { const t = Date.now(); for (const [k, v] of loginFails) if (v.reset < t) loginFails.delete(k); }, 60000).unref();

// per-phone lockout (any IP): 10 wrong PINs in 15 minutes locks that phone for 15 minutes
// Stored in the database so a restart does not wipe the lockout (a plain Map reset on every restart).
// login_locks table lives in db.js with the rest of the schema.
// The lock store is keyed by the phone alone, never phone+IP: a composite key would let every IP lock
// a phone on its own, so an attacker escapes the lock just by changing IP and the lock means nothing.
// The store a stranger can fill is the in-memory map of numbers with no account, so that one keeps the
// hard ceiling: past SOUQ_LOGIN_LOCK_MAX entries (default 50,000, a few MB) the oldest go first. The
// database table holds real accounts only and has no ceiling and no eviction at all - see below.
// Two stores, and the split is the point.
//
// The first version wrote a row for every well-formed number and evicted the oldest when the table
// filled. The security review broke it in one step: with the ceiling at 50, ten wrong PINs locked a
// real account, sixty requests with made-up numbers pushed that row out as "oldest", and the correct
// PIN worked again. The attacker paid ten requests to lock an account and fifty more to unlock it.
//
// So a real account's lock lives in the database and is never evicted by anyone. Numbers with no
// account live in a bounded in-memory map: they still lock, identically and for the same window, so
// the answer a stranger sees does not depend on whether the number exists - but they cannot displace
// a real lock, and they cannot grow the database at all.
const LOCK_MAX = Number(process.env.SOUQ_LOGIN_LOCK_MAX) || 50000;
const unknownLocks = new Map();   // phone -> { count, reset } for numbers with no account, capped at LOCK_MAX
const phoneFails = {
  get(phone) {
    const r = db.prepare('SELECT count, reset_at AS reset FROM login_locks WHERE phone=?').get(phone);
    if (r) return r.reset > Date.now() ? r : undefined;
    const m = unknownLocks.get(phone);
    return m && m.reset > Date.now() ? m : undefined;
  },
  set(phone, v, registered) {
    if (registered) {
      db.prepare('INSERT INTO login_locks(phone,count,reset_at) VALUES (?,?,?) ON CONFLICT(phone) DO UPDATE SET count=excluded.count, reset_at=excluded.reset_at').run(phone, v.count, v.reset);
      // No eviction here on purpose, and no ceiling either: this table now only ever holds rows for
      // numbers that have an account, so its size is bounded by the number of accounts, not by traffic.
      // The ceiling moved to the in-memory map below, which is the only store a stranger can fill.
      return;
    }
    unknownLocks.set(phone, v);
    if (unknownLocks.size > LOCK_MAX) {
      // oldest reset first, the same rule the database used to apply, but only to numbers with no account
      const oldest = [...unknownLocks.entries()].sort((a, b) => a[1].reset - b[1].reset).slice(0, unknownLocks.size - LOCK_MAX);
      for (const [k] of oldest) unknownLocks.delete(k);
    }
  },
  delete(phone) { db.prepare('DELETE FROM login_locks WHERE phone=?').run(phone); unknownLocks.delete(phone); },
};
setInterval(() => { try { db.prepare('DELETE FROM login_locks WHERE reset_at < ?').run(Date.now()); } catch { } }, 60000).unref();

const DUMMY_PIN_HASH = hashPin('000000');

// Hashing is the expensive thing on this path, so it gets a ceiling of its own: at most
// SOUQ_HASH_CONCURRENCY hashes run at once (default 2) and the rest wait in a queue. Past
// SOUQ_HASH_QUEUE_MAX waiting (default 32) the answer is an immediate 429 busy with no hash at all,
// identical for a registered and an unknown number, so the shed load cannot become an oracle either.
const HASH_CONCURRENCY = Number(process.env.SOUQ_HASH_CONCURRENCY) || 2;
const HASH_QUEUE_MAX = Number(process.env.SOUQ_HASH_QUEUE_MAX) || 32;
let hashRunning = 0; const hashQueue = [];
function withHashSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      hashRunning += 1;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { hashRunning -= 1; const next = hashQueue.shift(); if (next) next(); });
    };
    if (hashRunning < HASH_CONCURRENCY) run(); else hashQueue.push(run);
  });
}
const hashBusy = () => hashRunning >= HASH_CONCURRENCY && hashQueue.length >= HASH_QUEUE_MAX;
// Every hash that can be reached from an HTTP route goes through the slot. The synchronous forms stay
// for startup work (seeding, the legacy plaintext migration) where nothing else is being served yet.
// The security review measured the gap this closes: twelve concurrent /api/auth/otp/confirm requests
// held /api/health at 41-117ms because that route still called the blocking hash.
const verifyPinSlot = (pin, stored) => withHashSlot(() => verifyPinAsync(pin, stored));
const hashPinSlot = (pin) => withHashSlot(() => hashPinAsync(pin));
app.post('/api/auth/login', async (req, res) => {
  const { phone, pin } = req.body || {};
  if (typeof phone !== 'string' || typeof pin !== 'string') return res.status(400).json({ error: 'phone and pin must be text' });
  // The only two checks allowed to answer before a hash: the types above and the shape here. Anything
  // else that returns early would be a faster reply, and a faster reply is the enumeration oracle.
  if (!/^01\d{9}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  if (!RL_OFF && hashBusy()) return res.status(429).json({ error: 'busy, try again in a moment' });
  const ipRec = ipFails.get(req.ip);
  if (!RL_OFF && ipRec && ipRec.count >= IP_FAIL_LIMIT && ipRec.reset > Date.now()) {
    return res.status(429).json({ error: 'too many failed sign-ins from this connection, try again in a minute' });
  }
  const pf = phoneFails.get(phone);
  if (!RL_OFF && pf && pf.count >= 10 && pf.reset > Date.now()) {
    // A locked number still burns one scrypt, so "locked" and "wrong pin" cost the same and the 429
    // does not become the answer that tells an attacker the number exists.
    await withHashSlot(() => verifyPinAsync(pin, DUMMY_PIN_HASH));
    return res.status(429).json({ error: 'account temporarily locked, try again later' });
  }
  const key = `${phone}|${req.ip}`;
  const rec = loginFails.get(key);
  if (!RL_OFF && rec && rec.count >= 5 && rec.reset > Date.now()) {
    await withHashSlot(() => verifyPinAsync(pin, DUMMY_PIN_HASH));   // same reason: this 429 must not be the fast path either
    return res.status(429).json({ error: 'too many attempts, try again in a minute' });
  }
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone || '');
  // unknown phone: still burn one scrypt so the response time does not reveal which phones are registered
  if (!u) await withHashSlot(() => verifyPinAsync(pin, DUMMY_PIN_HASH));
  if (!u || !(await withHashSlot(() => verifyPinAsync(pin, u.pin)))) {
    const r = loginFails.get(key) || { count: 0, reset: Date.now() + 60000 };
    r.count += 1;
    loginFails.set(key, r);
    // The lock row is written for EVERY well-formed number, registered or not. Writing it only for
    // users is what turned a 429-vs-401 difference plus a missing row into a list of real accounts.
    const q = phoneFails.get(phone) || { count: 0, reset: Date.now() + 15 * 60000 };
    q.count += 1; if (q.count >= 10) q.reset = Date.now() + 15 * 60000;
    phoneFails.set(phone, q, !!u);
    const ir = ipFails.get(req.ip) || { count: 0, reset: Date.now() + 60000 };
    ir.count += 1; ipFails.set(req.ip, ir);
    return res.status(401).json({ error: 'wrong phone or pin' });
  }
  loginFails.delete(key); phoneFails.delete(phone);
  if (!u.pin.startsWith('s1:')) db.prepare('UPDATE users SET pin=? WHERE id=?').run(await withHashSlot(() => hashPinAsync(pin)), u.id);
  // an admin who enrolled a second factor gets a challenge, not a session
  if (u.is_admin && u.totp_enabled_at) return res.json(issueAdminChallenge(u.id, req.body?.device_id));
  const issued = issueSession(u.id, req.body?.device_id);
  res.json({ ...issued, user: { ...sellerSummary(u.id), is_admin: !!u.is_admin } });
});

// ---------- admin two-factor ----------
// A PIN alone is not enough for an account that can suspend users and move listings. The second
// factor is a TOTP code (any authenticator app); the challenge below lives five minutes and dies
// after five wrong codes.
const TOTP_WINDOW = Number(process.env.SOUQ_TOTP_WINDOW || 1);   // steps of drift accepted each way
const adminChallenges = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of adminChallenges) if (v.exp < t) adminChallenges.delete(k); }, 60000).unref();

function issueAdminChallenge(userId, deviceId) {
  const challenge = crypto.randomBytes(18).toString('hex');
  adminChallenges.set(challenge, { userId, deviceId, exp: Date.now() + 5 * 60000, fails: 0 });
  return { two_factor_required: true, challenge, expires_in_seconds: 300 };
}

app.post('/api/auth/2fa', (req, res) => {
  const key = String(req.body?.challenge || '');
  const c = adminChallenges.get(key);
  if (!c || c.exp < Date.now()) return res.status(401).json({ error: 'challenge expired, sign in again' });
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(c.userId);
  const v = verifyTotp(u && u.totp_secret, req.body?.code, { lastStep: (u && u.totp_last_step) || 0, window: TOTP_WINDOW });
  if (!v.ok) {
    c.fails += 1;
    if (c.fails >= 5) adminChallenges.delete(key);
    return res.status(401).json({ error: 'wrong code' });
  }
  adminChallenges.delete(key);
  db.prepare('UPDATE users SET totp_last_step=? WHERE id=?').run(v.step, u.id);
  const issued = issueSession(u.id, c.deviceId);
  res.json({ ...issued, user: { ...sellerSummary(u.id), is_admin: !!u.is_admin } });
});

app.post('/api/admin/2fa/setup', auth, adminOnly, (req, res) => {
  const secret = generateSecret();
  db.prepare('UPDATE users SET totp_secret=?, totp_enabled_at=NULL, totp_last_step=0 WHERE id=?').run(secret, req.user.id);
  res.json({ secret, otpauth_url: otpauthUrl(secret, req.user.phone || String(req.user.id)), note: 'أضف السر في تطبيق المصادقة، وبعدها أكّد بكود واحد' });
});

app.post('/api/admin/2fa/enable', auth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT totp_secret FROM users WHERE id=?').get(req.user.id);
  if (!u || !u.totp_secret) return res.status(400).json({ error: 'start the setup first', next: 'POST /api/admin/2fa/setup' });
  const v = verifyTotp(u.totp_secret, req.body?.code);
  if (!v.ok) return res.status(400).json({ error: 'wrong code' });
  db.prepare('UPDATE users SET totp_enabled_at=?, totp_last_step=? WHERE id=?').run(Date.now(), v.step, req.user.id);
  // Enrolling only protects future sign-ins if the sessions already open die with it. The session
  // that may be the reason for enrolling is exactly the one we cannot trust any more.
  const killed = db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.user.id).changes;
  const revoked = db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(Date.now(), req.user.id).changes;
  res.json({ ok: true, two_factor: true, sessions_closed: killed, refresh_tokens_revoked: revoked, next: 'sign in again with your code' });
});

app.post('/api/admin/2fa/disable', auth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT totp_secret, totp_enabled_at, totp_last_step FROM users WHERE id=?').get(req.user.id);
  if (!u || !u.totp_enabled_at) return res.status(400).json({ error: 'two-factor is not enabled' });
  const v = verifyTotp(u.totp_secret, req.body?.code, { lastStep: u.totp_last_step || 0, window: TOTP_WINDOW });
  if (!v.ok) return res.status(400).json({ error: 'wrong code' });
  db.prepare('UPDATE users SET totp_secret=NULL, totp_enabled_at=NULL, totp_last_step=0 WHERE id=?').run(req.user.id);
  res.json({ ok: true, two_factor: false });
});

// ---------- phone + 4-digit code sign-in (mobile app) ----------
// Additive to PIN login: /api/auth/login, the web and /api/me/verify are untouched.
// Same code machinery as phone verification (scrypt hash, 10-minute life, single use),
// except a correct code issues a session, so a new phone number becomes an account.
// login_otps table lives in db.js with the rest of the schema.
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_PER_WINDOW = 3;   // codes per phone per 10 minutes
const OTP_MAX_ATTEMPTS = 5;     // wrong guesses on one code, then the code is dead
const otpStarts = new Map();    // phone -> {count, reset}
const otpFails = new Map();     // phone|ip -> {count, reset}
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of otpStarts) if (v.reset < t) otpStarts.delete(k);
  for (const [k, v] of otpFails) if (v.reset < t) otpFails.delete(k);
}, 60000).unref();
setInterval(() => { try { db.prepare('DELETE FROM login_otps WHERE expires_at < ?').run(Date.now()); } catch { } }, 60000).unref();

// Per-IP ceiling on starting codes: the per-phone limit stops one number being hammered, but without
// this a caller walks through thousands of numbers and burns the message balance.
const OTP_IP_MAX = Number(process.env.SOUQ_OTP_IP_MAX || 20);   // starts per IP per hour
const OTP_IP_WINDOW_MS = Number(process.env.SOUQ_OTP_IP_WINDOW_MS || 3600000);
const otpIpStarts = new Map();  // ip -> {count, reset}
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of otpIpStarts) if (v.reset < t) otpIpStarts.delete(k);
}, 60000).unref();

app.post('/api/auth/otp/start', async (req, res) => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  if (!/^01\d{9}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  const ipKey = req.ip || 'anon';
  const ipGate = otpIpStarts.get(ipKey) || { count: 0, reset: Date.now() + OTP_IP_WINDOW_MS };
  if (ipGate.reset < Date.now()) { ipGate.count = 0; ipGate.reset = Date.now() + OTP_IP_WINDOW_MS; }
  if (!RL_OFF && ipGate.count >= OTP_IP_MAX) return res.status(429).json({ error: 'too many codes from this connection, try again later', retry: 'ساعة' });
  const gate = otpStarts.get(phone) || { count: 0, reset: Date.now() + OTP_TTL_MS };
  if (gate.reset < Date.now()) { gate.count = 0; gate.reset = Date.now() + OTP_TTL_MS; }
  if (!RL_OFF && gate.count >= OTP_MAX_PER_WINDOW) return res.status(429).json({ error: 'too many codes, try again later', retry: '١٠ دقايق' });
  gate.count += 1; otpStarts.set(phone, gate);
  ipGate.count += 1; otpIpStarts.set(ipKey, ipGate);
  const code = String(crypto.randomInt(1000, 10000));
  const now = Date.now();
  // stored for every phone, registered or not, so the response and the work done are identical:
  // that is what stops the endpoint from telling a caller which numbers already have accounts.
  db.prepare(`INSERT INTO login_otps(phone,code_hash,expires_at,attempts,created_at) VALUES (?,?,?,0,?)
    ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, created_at=excluded.created_at`)
    .run(phone, await hashPinSlot(code), now + OTP_TTL_MS, now);
  // WhatsApp first, SMS as the automatic fallback (server/messaging.js). The response says
  // which channel actually carried the code, so nothing claims a send that never happened.
  // if WhatsApp accepts the code but never confirms delivery, the code goes out again by SMS
  const sent = noteSend(await messenger.sendCode(phone, code, {
    onUnconfirmed: async ({ phone: to, code: again, messageId }) => {
      const row = db.prepare('SELECT status FROM wa_messages WHERE message_id=?').get(messageId);
      if (row && (row.status === 'delivered' || row.status === 'read')) return;
      const smsOk = await messenger.sendSmsOnly(to, again);
      db.prepare('UPDATE wa_messages SET status=?, status_at=? WHERE message_id=?')
        .run(smsOk ? 'fallback_sms' : 'fallback_failed', Date.now(), messageId);
    },
  }));
  if (sent.messageId) {
    db.prepare(`INSERT INTO wa_messages(message_id, phone, status, created_at) VALUES (?,?,?,?)
      ON CONFLICT(message_id) DO UPDATE SET status=excluded.status`)
      .run(sent.messageId, phone, 'sent', Date.now());
  }
  const delivered = sent.delivered;
  // the code itself never comes back unless this is the local demo
  // (SOUQ_DEMO_CODES=0 or NODE_ENV=production turns even that off).
  res.json({
    ok: true, delivered, channel: sent.channel || messenger.preferred, fallback: sent.fallback,
    expires_in_seconds: OTP_TTL_MS / 1000,
    ...(demoCodes() ? { demo: true, demo_code: code } : {}),
  });
});

app.post('/api/auth/otp/confirm', async (req, res) => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : String(req.body?.code ?? '');
  if (!/^01\d{9}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  const key = `${phone}|${req.ip}`;
  const rec = otpFails.get(key);
  if (!RL_OFF && rec && rec.count >= 5 && rec.reset > Date.now()) {
    return res.status(429).json({ error: 'too many attempts, try again in a minute' });
  }
  const bad = () => {
    const r = otpFails.get(key) || { count: 0, reset: Date.now() + 60000 };
    r.count += 1; otpFails.set(key, r);
    return res.status(400).json({ error: 'wrong code' });
  };
  // One place decides whether a code is right: this used to be a second copy of verifyOtpCode, and the
  // comment on that function already claimed there was only one. The two had to be kept in step by
  // hand, so a fix in one would silently not reach the other.
  const verdict = await verifyOtpCode(phone, code);
  if (!verdict.ok) {
    if (verdict.status === 410) return res.status(410).json({ error: verdict.error });
    if (verdict.status === 429) return res.status(429).json({ error: verdict.error });
    return bad();
  }
  otpFails.delete(key);
  // The code proved the phone is the owner's, so a PIN lock a stranger set by guessing must not
  // survive it: otherwise anyone can lock the real owner out of their own account for fifteen minutes
  // by sending ten wrong PINs, and the owner's only way back in is the channel that just failed.
  phoneFails.delete(phone);
  let u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  if (!u) {
    // a phone that proves itself gets an account with no usable PIN and no name yet:
    // the random PIN keeps PIN login closed until the owner sets one, the app asks for the name.
    const info = db.prepare('INSERT INTO users(name,phone,pin) VALUES (?,?,?)')
      .run('', phone, await hashPinSlot(crypto.randomBytes(16).toString('hex')));
    u = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
  }
  // the code just proved the phone belongs to whoever is signing in
  db.prepare('UPDATE users SET verified=1, verify_code=NULL, verify_expires=NULL, verify_attempts=0 WHERE id=?').run(u.id);
  // an admin with a second factor does not get a session from a code alone either
  if (u.is_admin && u.totp_enabled_at) return res.json(issueAdminChallenge(u.id, req.body?.device_id));
  const issued = issueSession(u.id, req.body?.device_id);
  // exactly the shape /api/auth/login returns, new account or old
  res.json({ ...issued, user: { ...sellerSummary(u.id), is_admin: !!u.is_admin } });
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
// Demo codes are OFF unless the environment turns them on explicitly (SOUQ_DEMO_CODES=1).
// The old default was the other way round, which meant every deployment returned the code in the
// API response: anyone could sign in as anyone by asking for a code on their phone number.
const demoCodes = () => process.env.SOUQ_DEMO_CODES === '1' && process.env.NODE_ENV !== 'production';
// The SMS provider lives in server/sms.js: one HTTP adapter, configured by env, and every send
// reports whether it actually left the server. No provider means no code and no false "ok".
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
async function finishPinReset(userId, pin) {
  db.prepare('UPDATE users SET pin=?, reset_hash=NULL, reset_expires=NULL, reset_attempts=0 WHERE id=?').run(await hashPinSlot(pin), userId);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
  notify(userId, 'security', 'تم تغيير الرقم السري', 'لو مش إنت اللي غيّرته، استخدم كود الاسترجاع فورًا أو كلّم الدعم.');
}
app.post('/api/auth/recover/start', async (req, res) => {
  const phone = req.body?.phone;
  if (typeof phone !== 'string' || !/^\d{11}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  if (!RL_OFF && !recoverThrottle(req, phone, 'start')) return res.status(429).json({ error: 'too many attempts, try again later' });
  // P0 fix: no SMS provider means no code. Answer honestly (same shape for every phone, so it
  // still never reveals whether an account exists) instead of "ok" for a message nobody sent.
  if (!smsConfigured() && !demoCodes()) {
    return res.status(503).json({ error: 'sms_not_configured', note: 'استرجاع الحساب مش متاح دلوقتي. جرّب كود الاسترجاع، أو كلّم الدعم.' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  const u = db.prepare('SELECT id,is_admin FROM users WHERE phone=?').get(phone);
  let sent = false;
  if (u && !u.is_admin) {
    db.prepare('UPDATE users SET reset_hash=?, reset_expires=?, reset_attempts=0 WHERE id=?').run(await hashPinSlot(code), Date.now() + 10 * 60000, u.id);
    await sendResetCode(phone, code); sent = true;
  }
  // identical shape for every phone, so the answer never reveals whether an account exists
  res.json({ ok: true, expires_in_minutes: 10, ...(demoCodes() ? { demo: true, demo_code: code } : {}) });
});
app.post('/api/auth/recover/confirm', async (req, res) => {
  const { phone, code, recovery_code, new_pin } = req.body || {};
  if (typeof phone !== 'string' || !/^\d{11}$/.test(phone)) return res.status(400).json({ error: 'phone must be 11 digits' });
  const bad = pinProblem(new_pin); if (bad) return res.status(400).json({ error: bad });
  if (!RL_OFF && !recoverThrottle(req, phone, 'confirm')) return res.status(429).json({ error: 'too many attempts, try again later' });
  const fail = () => res.status(400).json({ error: 'wrong or expired code' });
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  if (recovery_code !== undefined) {
    const rc = normRC(recovery_code);
    // always do one scrypt so timing is the same for unknown phones
    const ok = rc.length === 12 && await verifyPinSlot(rc, u?.recovery_hash || await hashPinSlot('x'));
    if (!u || !u.recovery_hash || !ok) return fail();
    await finishPinReset(u.id, new_pin);
    const next = newRecoveryCode(); // the used code is dead; a fresh one is shown once
    db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(await hashPinSlot(normRC(next)), u.id);
    return res.json({ ok: true, new_recovery_code: next });
  }
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return fail();
  if (!u || u.is_admin || !u.reset_hash || !u.reset_expires || u.reset_expires < Date.now()) { await verifyPinSlot(code, await hashPinSlot('x')); return fail(); }
  if (!RL_OFF && (u.reset_attempts || 0) >= 5) return res.status(429).json({ error: 'too many attempts, ask for a new code' });
  if (!await verifyPinSlot(code, u.reset_hash)) { db.prepare('UPDATE users SET reset_attempts=reset_attempts+1 WHERE id=?').run(u.id); return fail(); }
  await finishPinReset(u.id, new_pin);
  res.json({ ok: true });
});
app.post('/api/me/recovery-code', auth, async (req, res) => {
  const pin = req.body?.pin;
  if (typeof pin !== 'string' || !await verifyPinSlot(pin, req.user.pin)) return res.status(403).json({ error: 'wrong pin' });
  const rc = newRecoveryCode();
  db.prepare('UPDATE users SET recovery_hash=? WHERE id=?').run(await hashPinSlot(normRC(rc)), req.user.id);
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
app.post('/api/me/delete', auth, async (req, res) => {
  const { pin } = req.body || {};
  if (req.user.is_admin) return res.status(400).json({ error: 'admin account cannot be deleted here' });
  const q = phoneFails.get(req.user.phone) || { count: 0, reset: Date.now() + 15 * 60000 };
  if (!RL_OFF && q.count >= 5 && Date.now() < q.reset) return res.status(429).json({ error: 'too many attempts' });
  if (typeof pin !== 'string' || !await verifyPinSlot(pin, req.user.pin)) { q.count += 1; phoneFails.set(req.user.phone, q); return res.status(403).json({ error: 'wrong pin' }); }
  const id = req.user.id;
  db.transaction(() => {
    db.prepare("UPDATE listings SET status='hidden' WHERE user_id=? AND status IN ('active','pending')").run(id);
    for (const t of ['sessions', 'favorites', 'saved_searches', 'notifications']) db.prepare(`DELETE FROM ${t} WHERE user_id=?`).run(id);
    db.prepare("UPDATE users SET name='حساب محذوف', phone=?, pin='x', governorate='', recovery_hash=NULL, reset_hash=NULL, reset_expires=NULL, verified=0 WHERE id=?").run('deleted-' + id, id);
  })();
  res.json({ ok: true });
});

app.post('/api/me/pin', auth, async (req, res) => {
  const { old_pin, new_pin } = req.body || {};
  if (typeof old_pin !== 'string' || !await verifyPinSlot(old_pin, req.user.pin)) {
    const q = phoneFails.get(req.user.phone) || { count: 0, reset: Date.now() + 15 * 60000 }; q.count += 1; phoneFails.set(req.user.phone, q);
    return res.status(403).json({ error: 'wrong pin' });
  }
  const bad = pinProblem(new_pin); if (bad) return res.status(400).json({ error: bad });
  const keep = (req.headers.authorization || '').slice(7);
  db.prepare('UPDATE users SET pin=? WHERE id=?').run(await hashPinSlot(new_pin), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(req.user.id, hashToken(keep));
  // a PIN change is a security notice: it ignores the notification switches on purpose
  notify(req.user.id, 'security', 'تم تغيير الرقم السري', 'لو مش إنت اللي غيّرته، استخدم كود الاسترجاع فورًا أو كلّم الدعم.');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json({ ...sellerSummary(req.user.id), is_admin: !!req.user.is_admin, hide_activity: !!req.user.hide_activity }));

app.put('/api/me', auth, (req, res) => {
  const { hide_activity, name, governorate, avatar } = req.body || {};
  if (hide_activity !== undefined && typeof hide_activity !== 'boolean') return res.status(400).json({ error: 'hide_activity boolean required' });
  if (name !== undefined) {
    const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
    if (clean.length < 2 || clean.length > 60) return res.status(400).json({ error: 'name must be 2-60 characters' });
    db.prepare('UPDATE users SET name=? WHERE id=?').run(clean, req.user.id);
  }
  // governorate drives the "near me" filter and distance ordering, so it must be a real one
  if (governorate !== undefined) {
    if (typeof governorate !== 'string' || !GOVERNORATES.includes(governorate)) return res.status(400).json({ error: 'unknown governorate' });
    db.prepare('UPDATE users SET governorate=? WHERE id=?').run(governorate, req.user.id);
  }
  // avatar must be a path this server itself produced ("" clears it); never an arbitrary URL
  if (avatar !== undefined) {
    if (typeof avatar !== 'string') return res.status(400).json({ error: 'avatar must be text' });
    if (avatar !== '') {
      if (!/^\/uploads\/[A-Za-z0-9._-]+$/.test(avatar)) return res.status(400).json({ error: 'avatar must be an uploaded file' });
      const avatarName = avatar.replace('/uploads/', '');
      if (!fs.existsSync(path.join(UPLOADS_DIR, avatarName))) return res.status(400).json({ error: 'avatar file not found' });
      // existence is not ownership: a file another account uploaded is not this account's to use
      if (!ownsMedia(req.user.id, avatar)) return res.status(403).json({ error: 'not your file' });
    }
    db.prepare('UPDATE users SET avatar=? WHERE id=?').run(avatar, req.user.id);
    if (avatar) {
      const avatarFile = avatar.replace('/uploads/', '');
      recordMedia({ userId: req.user.id, kind: 'avatar', key: avatar, bytes: fileBytes(UPLOADS_DIR, avatarFile), checksum: fileChecksum(UPLOADS_DIR, avatarFile) });
    }
  }
  if (hide_activity !== undefined) db.prepare('UPDATE users SET hide_activity=? WHERE id=?').run(hide_activity ? 1 : 0, req.user.id);
  const me = db.prepare('SELECT name, governorate, avatar, hide_activity FROM users WHERE id=?').get(req.user.id);
  res.json({ ok: true, name: me.name, governorate: me.governorate, avatar: me.avatar || '', hide_activity: !!me.hide_activity });
});

// ---------- notification switches (per group, stored on the server) ----------
app.get('/api/me/notification-prefs', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM notification_prefs WHERE user_id=?').get(req.user.id);
  const out = {};
  for (const g of NOTIFY_GROUPS) out[g] = row ? !!row[g] : true;
  res.json({ prefs: out, groups: NOTIFY_GROUPS });
});
app.put('/api/me/notification-prefs', auth, (req, res) => {
  const body = req.body || {};
  const keys = Object.keys(body);
  if (!keys.length) return res.status(400).json({ error: 'no fields' });
  const bad = keys.filter(k => !NOTIFY_GROUPS.includes(k));
  if (bad.length) return res.status(400).json({ error: 'unknown group', fields: bad });
  const nonBool = keys.filter(k => typeof body[k] !== 'boolean');
  if (nonBool.length) return res.status(400).json({ error: 'values must be boolean', fields: nonBool });
  db.prepare('INSERT OR IGNORE INTO notification_prefs(user_id) VALUES (?)').run(req.user.id);
  for (const k of keys) db.prepare(`UPDATE notification_prefs SET ${k}=? WHERE user_id=?`).run(body[k] ? 1 : 0, req.user.id);
  const row = db.prepare('SELECT * FROM notification_prefs WHERE user_id=?').get(req.user.id);
  const out = {};
  for (const g of NOTIFY_GROUPS) out[g] = !!row[g];
  res.json({ ok: true, prefs: out });
});
app.post('/api/auth/logout', auth, (req, res) => {
  const h = req.headers.authorization || '';
  db.prepare('DELETE FROM sessions WHERE token=?').run(hashToken(h.slice(7)));
  // the device's refresh token dies with the session, otherwise sign-out would only last an hour
  const rt = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
  if (rt) db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE token_hash=? AND user_id=? AND revoked_at IS NULL').run(Date.now(), hashToken(rt), req.user.id);
  res.json({ ok: true });
});

// ---------- M63 demo phone verification ----------
// Real version: code goes out by SMS. Demo: the code is returned to the screen and clearly
// labeled demo. The flow (code entry, wrong-code handling, attempt limits, badge) is real.
const verifyFails = new Map();
setInterval(() => { const t = Date.now(); for (const [k, v] of verifyFails) if (v.reset < t) verifyFails.delete(k); }, 60000).unref();
const verifyStarts = new Map(); // userId -> {count, reset}
const VERIFY_TTL_MS = 10 * 60000;
app.post('/api/me/verify/start', auth, async (req, res) => {
  if (req.user.verified) return res.status(409).json({ error: 'already verified' });
  const gate = verifyStarts.get(req.user.id) || { count: 0, reset: Date.now() + VERIFY_TTL_MS };
  if (gate.reset < Date.now()) { gate.count = 0; gate.reset = Date.now() + VERIFY_TTL_MS; }
  if (!RL_OFF && gate.count >= 3) return res.status(429).json({ error: 'too many codes, try again later', retry: '١٠ دقايق' });
  gate.count += 1; verifyStarts.set(req.user.id, gate);
  const code = String(crypto.randomInt(1000, 10000));
  // stored hashed with a 10-minute life: a leaked database row is not a usable code
  db.prepare('UPDATE users SET verify_code=?, verify_expires=?, verify_attempts=0 WHERE id=?')
    .run(await hashPinSlot(code), Date.now() + VERIFY_TTL_MS, req.user.id);
  const sent = noteSend(await messenger.sendCode(req.user.phone, code));
  const delivered = sent.delivered;
  // the code itself never comes back in the response unless this is the local demo
  // (SOUQ_DEMO_CODES=0 or NODE_ENV=production turns even that off).
  res.json({
    ok: true, delivered, channel: sent.channel || messenger.preferred, fallback: sent.fallback,
    expires_in_seconds: VERIFY_TTL_MS / 1000,
    ...(demoCodes() ? { demo: true, demo_code: code } : {}),
  });
});
app.post('/api/me/verify/confirm', auth, async (req, res) => {
  if (req.user.verified) return res.status(409).json({ error: 'already verified' });
  const rec = verifyFails.get(req.user.id) || { count: 0, reset: Date.now() + 60000 };
  if (!RL_OFF && rec.count >= 5 && rec.reset > Date.now()) return res.status(429).json({ error: 'too many attempts, try again in a minute' });
  const row = db.prepare('SELECT verify_code, verify_expires, verify_attempts FROM users WHERE id=?').get(req.user.id);
  const code = String(req.body?.code || '');
  const expired = !row?.verify_expires || Number(row.verify_expires) < Date.now();
  const ok = !!row?.verify_code && /^\d{4}$/.test(code) && !expired && await verifyPinSlot(code, row.verify_code);
  if (!ok) {
    rec.count += 1; verifyFails.set(req.user.id, rec);
    db.prepare('UPDATE users SET verify_attempts=COALESCE(verify_attempts,0)+1 WHERE id=?').run(req.user.id);
    return res.status(expired && row?.verify_code ? 410 : 400).json({ error: expired && row?.verify_code ? 'code expired, ask for a new one' : 'wrong code' });
  }
  verifyFails.delete(req.user.id);
  db.prepare('UPDATE users SET verified=1, verify_code=NULL, verify_expires=NULL, verify_attempts=0 WHERE id=?').run(req.user.id);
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
/** @type {Array<[number, string[]]>} */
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
    const normDesc = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(description,'')),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    // any typed word in the title or the description, through the index on both columns
    const orC = searchClause(tokens.map(w => [w]), ' OR ', normSql, normDesc);
    const scope = `status='active' AND price>0 AND listing_type='sale' AND `;
    const agg = `SELECT COUNT(*) c, AVG(price) a, MIN(price) mn, MAX(price) mx FROM listings l WHERE ${scope}`;
    const sampleSql = `SELECT id, title, price FROM listings l WHERE ${scope}`;
    const tail = ` ORDER BY views DESC, created_at DESC, id DESC LIMIT 3`;
    let r = db.prepare(agg + orC.sql).get(...orC.params);
    let rows = [];
    if (r.c) rows = db.prepare(sampleSql + orC.sql + tail).all(...orC.params);
    // the index answered nothing: the old substring pass runs once, so the form never loses its
    // suggestions. It covers both columns, like the index it stands in for.
    if (!r.c) {
      const where = tokens.map(() => `(${normSql} LIKE ? OR ${normDesc} LIKE ?)`).join(' OR ');
      const params = tokens.flatMap(w => [`%${w}%`, `%${w}%`]);
      r = db.prepare(agg + `(${where})`).get(...params);
      if (r.c) rows = db.prepare(sampleSql + `(${where})` + tail).all(...params);
    }
    if (r.c >= 1) similar = { count: r.c, avg: Math.round(r.a), min: r.mn, max: r.mx, sample: rows.map(s => ({ id: s.id, title: s.title, price: s.price })) };
  }
  res.json({ suggested_category_id: suggested, similar });
});

// Help assistant (read-only, no external AI): answers how-to questions and searches active listings. Changes nothing.
const ASSIST_HITS = new Map();
/** @type {Array<[string[], string]>} */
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
  const normDesc = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(description,'')),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
  // any typed word in the title or the description, through the index on both columns
  const orC = searchClause(tokens.map(w => [w]), ' OR ', normSql, normDesc);
  const pick = `SELECT id, title, price, risky FROM listings l WHERE status='active' AND `;
  const tail = ` ORDER BY views DESC, created_at DESC, id DESC LIMIT 3`;
  // The substring second pass is gone. It scanned every active row on a miss - 150-184ms against 34-83ms for
  // a hit, all of it synchronous on the event loop, and the only path an anonymous caller could make
  // expensive. The search box has its own fallback; the assistant answering "nothing matched" is honest.
  const rows = db.prepare(pick + orC.sql + tail).all(...orC.params);
  if (!rows.length) return res.json({ answer: 'ما لقيتش إعلانات مطابقة دلوقتي. تقدر تضيف طلب في "مطلوب".', hints, listings: [] });
  // A flagged listing is quoted back with its flag, in words: this surface shows a stranger a listing they
  // did not go looking for, and the flag was being dropped here while every other surface rendered it.
  const flagged = rows.filter(r => r.risky).length;
  const warn = flagged ? ` ⚠️ وفيهم ${flagged} إعلان متبلّغ عنه كاحتمال نصب — خد بالك وماتدفعش قبل المعاينة.` : '';
  res.json({ answer: 'لقيت ' + rows.length + ' إعلان قريب:' + warn, hints, listings: rows.map(r => ({ id: r.id, title: r.title, price: r.price, risky: !!r.risky })) });
});

app.get('/api/meta', (req, res) => {
  const demo = demoData();
  // boot_id: a test proves the server that answered is the one it started. With a fixed port a foreign
  // server holding it answered a test that never checked whose it was, and a broken copy still read
  // green. Gated on the harness marker, not on NODE_ENV and not on loopback (behind nginx every real
  // client looks like 127.0.0.1, so a loopback gate would publish it in production). In production the
  // field is ABSENT, not null and not empty, and it is never logged. A pid cannot do this job: pids recycle.
  const bootId = process.env.SOUQ_TEST_HARNESS === '1' && process.env.SOUQ_BOOT_ID ? String(process.env.SOUQ_BOOT_ID).slice(0, 64) : null;
  if (bootId) res.set('Cache-Control', 'no-store');
  // scrypt_calls rides the same gate as boot_id: a test can prove the login path paid exactly one hash on
  // every branch without timing anything. Absent in production, never logged.
  res.json({ ...(bootId ? { boot_id: bootId, scrypt_calls: scryptCallCount() } : {}), demo: demo.total > 0 || (process.env.SOUQ_DEMO !== '0' && process.env.NODE_ENV !== 'production'),
    demo_data: { present: demo.listings > 0 || (demo.users > 0 && getSetting('demo_cleared') !== '1'), users: demo.users, listings: demo.listings, cleared: getSetting('demo_cleared') === '1' },
    real_mode: REAL_RUN,  donate_max: DONATE_MAX, donate_active_cap: DONATE_ACTIVE_CAP, donate_market_ratio: DONATE_MARKET_RATIO, donate_min_age_days: donateMinAgeDays(), 
    rate_limits: RL_OFF ? 'off' : 'on',
    store_name: getSetting('store_name'),
    announcement: getSetting('announcement'),
    featured_price: Number(getSetting('featured_price', '15')),
    governorates: GOVERNORATES,
    conditions: CONDITIONS,
    categories: db.prepare('SELECT * FROM categories ORDER BY sort').all().map(c => ({ ...c, rent_allowed: RENT_CATEGORIES.includes(c.slug) })),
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
  const normDesc = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(description,'')),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
  const toks = nq.split(' ').filter(Boolean).slice(0, 4);
  // every typed word (or a synonym of it) must appear in the title or the description, through the
  // index on both columns; titles that start with the typed text still come first
  const sugGroups = toks.map(w => expand(w).map(v => normAr(v)).filter(Boolean));
  const sug = searchClause(sugGroups, ' AND ', norm, normDesc);
  const sugSql = `SELECT id, title, price FROM listings l WHERE status='active' AND `;
  const sugOrder = ` ORDER BY (instr(${norm}, ?) = 1) DESC, featured DESC, views DESC, id DESC LIMIT 6`;
  let rows = db.prepare(sugSql + sug.sql + sugOrder).all(...sug.params, nq);
  // a suggestion box that goes empty where it used to suggest something is worse than a slow one: when
  // the index answers nothing, the old substring pass runs once, over the same two columns
  if (!rows.length) {
    const conds = toks.map(w => `(${expand(w).map(() => `${norm} LIKE ? ESCAPE '\\' OR ${normDesc} LIKE ? ESCAPE '\\'`).join(' OR ')})`).join(' AND ');
    const ps = toks.flatMap(w => expand(w).flatMap(v => { const p = `%${v.replace(/[%_\\]/g, m => '\\' + m)}%`; return [p, p]; }));
    rows = db.prepare(`${sugSql}${conds}${sugOrder}`).all(...ps, `${nq.replace(/[%_\\]/g, m => '\\' + m)}%`);
  }
  const cats = db.prepare('SELECT id, name_ar FROM categories').all().filter(c => normAr(c.name_ar).includes(nq)).slice(0, 3);
  let did_you_mean = null;
  if (!rows.length) { const v = vocabulary(); const fixed = toks.map(w => closest(w, v) || w); if (fixed.join(' ') !== toks.join(' ')) did_you_mean = fixed.join(' '); }
  res.json({ suggestions: rows, categories: cats, ...(did_you_mean ? { did_you_mean } : {}) });
});

let vocabCache = { at: 0, map: new Map() };
function vocabulary() {
  // P0 fix: the typo-tolerance probe rebuilt this from a 3000-row scan on every search that
  // contained an unknown word. It is cached for a minute, which bounds the work per request.
  if (vocabCache.map.size && Date.now() - vocabCache.at < 60000) return vocabCache.map;
  const m = new Map();
  for (const r of db.prepare("SELECT title FROM listings WHERE status='active' ORDER BY id DESC LIMIT 3000").all())
    for (const w of normAr(asciiDigits(r.title)).split(' ')) if (w.length >= 3 && !/^\d+$/.test(w)) m.set(w, (m.get(w) || 0) + 1);
  vocabCache = { at: Date.now(), map: m };
  return m;
}
const termHits = new Map();
setInterval(() => termHits.clear(), 3600000).unref();
function searchTermOk(ip) { const n = (termHits.get(ip) || 0) + 1; termHits.set(ip, n); return n <= (Number(process.env.SOUQ_TERM_LIMIT) || 30); }
app.get('/api/listings', async (req, res) => {
  const { q, category, min, max, governorate, condition, sort, featured, status } = req.query;
  // P0 fix: bound the search input. A long or repeated q made the tokenizer do unbounded work.
  if (typeof q === 'string' && q.length > 64) return res.status(400).json({ error: 'query too long' });
  const where = [];
  const params = [];
  const viewer = status === 'all' ? optionalUser(req) : null;
  const wantStatus = status === 'all' ? null : 'active';
  if (wantStatus) { where.push('l.status=?'); params.push(wantStatus); }
  else if (!(viewer && viewer.is_admin)) where.push("l.status IN ('active','sold')"); // moderated listings never leak to the public
  let meiliIds = null;
  let qClause = null, correctedQ = null, relaxed = false;
  // A query with nothing searchable left in it - spaces, punctuation only, an emoji - is not a search.
  // It used to fall through to the no-token substring branch below and come back as an empty page,
  // which reads as a bug to whoever typed "%" or "   " and pressed search. normAr strips every
  // character that is not a letter, a digit or a space, so all of those normalize to the empty string
  // (measured 10:28: '%' -> '', '_' -> '', '   ' -> '', "\"'*(" -> '', emoji -> ''). An empty box and
  // such a query now return the same feed.
  const qNorm = typeof q === 'string' ? normAr(asciiDigits(q)) : '';
  if (qNorm) {
    // M55 tokenized normalized-Arabic search: every token must hit title or description (AND across
    // tokens, OR across fields), matched on normalized forms so ايفون finds آيفون and ة/ه unify.
    // Fallback to the legacy contiguous LIKE for queries with no usable token (e.g. 1-char).
    const normSql = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(l.title),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    const normDesc = "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(l.description,'')),'\u0623','\u0627'),'\u0625','\u0627'),'\u0622','\u0627'),'\u0629','\u0647'),'\u0649','\u064A')";
    const nq0 = qNorm;
    let toks = nq0.split(' ').filter(w => w.length >= 2).slice(0, 4);
    // The same question, asked of the search index instead of a table scan: does this word exist in
    // anything active? On a word that matches nothing the LIKE version walked every active row (93ms on
    // 100,000 listings); this one is 0.01ms. Tokens come out of normAr as letters, digits and spaces
    // only, so nothing here can be read as an FTS operator; they are quoted anyway.
    const ftsQuery = (words) => words.map(v => `"${String(v).replace(/"/g, '')}"`).join(' OR ');
    const hit = (w) => !!db.prepare("SELECT 1 FROM listings_fts f JOIN listings l ON l.id=f.rowid WHERE listings_fts MATCH ? AND l.status='active' LIMIT 1").get(ftsQuery(expand(w)));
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
    // an empty index (or a query with no hits) must fall back to SQLite, not return zero results
    if (Array.isArray(meiliIds) && !meiliIds.length) meiliIds = null;
    if (meiliIds) {
      where.push(meiliIds.length ? `l.id IN (${meiliIds.map(() => '?').join(',')})` : '0');
      params.push(...meiliIds);
    } else if (toks.length) {
      // each word may match any of its synonyms (ايفون / iphone / آيفون); all words must match (AND).
      // The match runs on listings_fts, which has been kept current by triggers since migration 14 and
      // stores the same letter folding this route applies (أإآ -> ا, ة -> ه, ى -> ي, Arabic-Indic digits
      // to ASCII). One subquery per word, so a word that matches nothing costs one index lookup instead
      // of a scan of every active row.
      // every word (or one of its synonyms) must match, in the title or in the description, through the
      // index. A word shorter than FTS_MIN has no entry under the trigram tokenizer - a MATCH on it
      // returns zero rows without raising - so searchClause answers that word with instr over the rows
      // instead of losing the search. The two joins carry their own parameter lists: the MATCH string
      // differs between AND and OR, so they cannot share one array.
      const groups = toks.map(w => expand(w).map(v => normAr(v)).filter(Boolean));
      const scAnd = searchClause(groups, ' AND ', normSql, normDesc);
      const scOr = searchClause(groups, ' OR ', normSql, normDesc);
      const qAt = params.length;
      qClause = { and: scAnd.sql, or: scOr.sql, params: scAnd.params, orParams: scOr.params, at: qAt, n: toks.length };
      where.push('@@Q@@'); params.push(...scAnd.params);
    } else {
      // % and _ are LIKE wildcards, and this is the last LIKE left in the listings search. After normAr
      // they cannot reach here from a user query (both normalize to a space and then disappear), so this
      // escape is defence in depth rather than the thing that decides the result - the same escape the
      // suggest path already uses. It is NOT verified by running, because it is unreachable today.
      const pat = `%${qNorm.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
      where.push("(l.title LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\')"); params.push(pat, pat);
    }
    // relevance scoring: title token = 3, description token = 1, full normalized phrase in title = +8,
    // recency (<7 days) = +2, popularity = +min(views/50, 3).
    //
    // The score is no longer used to order results: ordering is the feed order, deliberately. Measured
    // on 100,000 listings, a word that matches every listing took 271.89 ms (median) and 278.68 ms (p95)
    // ordered by score, against 0.09 ms ordered by the feed index - worse than the LIKE search it was
    // meant to replace. The feed order is also what a buyer sees today, so changing it is a product
    // decision, not a performance one. When relevance ranking comes back it comes behind a
    // candidate-count gate (a LIMIT 2001 probe was measured at 0.53-0.94 ms, p95 1.27).
  }
  if (false) {
    const term = '';
    db.prepare("INSERT INTO search_terms (q, count, last_at) VALUES (?, 1, datetime('now')) ON CONFLICT(q) DO UPDATE SET count=count+1, last_at=datetime('now')").run(term);
  }
  if (category) { where.push('l.category_id=?'); params.push(Number(category)); }
  if (['rent', 'sale', 'donate'].includes(req.query.type)) { where.push('l.listing_type=?'); params.push(req.query.type); }
  // symbolic listings never ride along in the general market view: they show only when the caller asks for them
  else { where.push("l.listing_type!='donate'"); }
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
  // Every order ends with `l.id DESC`. Without a final tiebreaker two listings created in the same
  // second come back in whatever order the plan produces, so the same search can shuffle between pages.
  let order = 'l.featured DESC, l.created_at DESC, l.id DESC';
  if (sort === 'price_asc') order = 'l.price ASC, l.id DESC';
  if (sort === 'price_desc') order = 'l.price DESC, l.id DESC';
  if (sort === 'newest') order = 'l.created_at DESC, l.id DESC';
  if (sort === 'views') order = 'l.views DESC, l.id DESC';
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
  // the relaxed pass carries its own parameter list, because the MATCH string it binds is the OR one
  let qParams = params;
  // nothing matches every word: show listings that match some of the words, and say so
  if (!total && qClause && (qClause.n||0) > 1) {
    // the OR pass binds the same filters in the same order and swaps only the query's own parameters,
    // which sit at a known offset: every other filter keeps its value
    const orParams = Array.isArray(qClause.orParams) && typeof qClause.at === 'number'
      ? [...params.slice(0, qClause.at), ...qClause.orParams, ...params.slice(qClause.at + qClause.params.length)]
      : params;
    base = mkBase(qClause.or);
    total = db.prepare(`SELECT COUNT(*) c ${base}`).get(...orParams).c;
    if (total) qParams = orParams;
    relaxed = total > 0;
  }
  // only searches that found something feed the trending list (stops junk and abuse from polluting it)
  if (q && total > 0 && !status && String(q).trim().length >= 2 && String(q).trim().length <= 40 && !/[<>]|https?:|www\./i.test(String(q)) && searchTermOk(req.ip)) {
    db.prepare("INSERT INTO search_terms (q, count, last_at) VALUES (?, 1, datetime('now')) ON CONFLICT(q) DO UPDATE SET count=count+1, last_at=datetime('now')").run(normAr(asciiDigits(q)).slice(0, 40));
  }
  const finalParams = qParams;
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

// P0 fix: a "deal" is an accepted offer (buyer/seller) or an accepted rent request on that
// listing. A chat thread or a pending offer is not a sale, so neither a rating nor the
// can_rate flag may rest on one.
// Publish ban ladder for confirmed violations (symbolic-price abuse and everything else the
// moderators confirm). Publishing is what stops: an account can still read, chat and buy.
function publishBan(userId) {
  const u = db.prepare('SELECT publish_banned_until, banned_permanent FROM users WHERE id=?').get(userId);
  if (!u) return null;
  if (u.banned_permanent) return { permanent: true, until: null };
  if (u.publish_banned_until && Date.parse(u.publish_banned_until.replace(' ', 'T') + 'Z') > Date.now()) return { permanent: false, until: u.publish_banned_until };
  return null;
}
function publishBlocked(req, res) {
  const b = publishBan(req.user.id);
  if (!b) return false;
  res.status(403).json({ error: b.permanent ? 'publishing disabled' : 'publishing suspended', until: b.until });
  return true;
}
function recordViolation(userId, listingId, kind, adminId) {
  db.prepare('INSERT INTO violations(user_id,listing_id,kind,admin_id) VALUES (?,?,?,?)').run(userId, listingId || null, kind || 'report', adminId || null);
  const n = db.prepare("SELECT COUNT(*) c FROM violations WHERE user_id=? AND created_at > datetime('now','-90 days')").get(userId).c;
  const donate = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND listing_type='donate'").get(userId).c;
  const donateBad = db.prepare("SELECT COUNT(DISTINCT listing_id) c FROM violations WHERE user_id=? AND kind='symbolic_price' AND created_at > datetime('now','-90 days')").get(userId).c;
  const ratio = donate > 0 ? Math.round((donateBad / donate) * 100) / 100 : 0;
  let action = 'warning', days = 0;
  // count first, then a pattern rule: five or more bad symbolic listings and over 30% of the
  // account's symbolic listings is permanent regardless of the count.
  if (n >= 4 || (donateBad >= 5 && ratio > 0.3)) { action = 'permanent'; db.prepare('UPDATE users SET banned_permanent=1 WHERE id=?').run(userId); }
  else if (n === 3) { action = 'ban_30_days'; days = 30; }
  else if (n === 2) { action = 'ban_7_days'; days = 7; }
  if (days) db.prepare(`UPDATE users SET publish_banned_until=datetime('now','+${days} days') WHERE id=?`).run(userId);
  const titles = {
    warning: ['تحذير على إعلان', 'إعلانك خالف شروط النشر. المخالفة الجاية بتوقف النشر ٧ أيام.'],
    ban_7_days: ['النشر موقوف ٧ أيام', 'بعد تكرار المخالفة. النشر بيرجع تلقائي بعد المدة.'],
    ban_30_days: ['النشر موقوف ٣٠ يوم', 'بعد تكرار المخالفات. النشر بيرجع تلقائي بعد المدة.'],
    permanent: ['النشر موقوف نهائياً', 'بعد تكرار المخالفات أو نسبة مخالفات عالية في قسم «بسعر رمزي».'],
  }[action];
  notify(userId, 'security', titles[0], titles[1], '');
  return { count: n, donate_listings: donate, donate_violations: donateBad, ratio, action, days };
}

function hasClosedDeal(a, b, listingId) {
  const lid = Number(listingId), x = Number(a), y = Number(b);
  if (!Number.isInteger(lid) || lid <= 0 || !x || !y || x === y) return false;
  const offer = db.prepare("SELECT 1 FROM offers WHERE listing_id=? AND status='accepted' AND ((buyer_id=? AND seller_id=?) OR (buyer_id=? AND seller_id=?)) LIMIT 1").get(lid, x, y, y, x);
  if (offer) return true;
  return !!db.prepare("SELECT 1 FROM rent_requests rr JOIN listings l ON l.id=rr.listing_id WHERE rr.listing_id=? AND rr.status='accepted' AND ((rr.renter_id=? AND l.user_id=?) OR (rr.renter_id=? AND l.user_id=?)) LIMIT 1").get(lid, x, y, y, x);
}

app.get('/api/listings/:id', (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  const user = optionalUser(req);
  // moderated (hidden/rejected) listings are visible only to their owner and admins.
  // A soft-deleted listing is different: it is on its way out, so only an admin can still open it
  // (moderation and restore), and nobody else learns that it ever existed.
  if (l.deleted_at && !(user && user.is_admin)) return res.status(404).json({ error: 'not found' });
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
    can_rate: !!user && user.id !== l.user_id && hasClosedDeal(user.id, l.user_id, l.id),
  });
});

// The symbolic ceiling for a category: the absolute cap, tightened by the market when there is enough
// data to speak of a market. Without a sample the absolute cap stands alone.
function symbolicCeiling(categoryId) {
  const prices = db.prepare("SELECT price FROM listings WHERE category_id=? AND status='active' AND listing_type!='donate' AND price>0")
    .all(Number(categoryId)).map((r) => Number(r.price)).sort((a, b) => a - b);
  if (!prices.length || prices.length < DONATE_MARKET_SAMPLE) return { ceiling: DONATE_MAX, median: null, sample: prices.length, applied: false };
  const median = prices[Math.floor(prices.length / 2)];
  // under a 500 EGP median the ratio is a couple of pounds and the absolute cap already covers it
  if (median < DONATE_MARKET_MIN_MEDIAN) return { ceiling: DONATE_MAX, median, sample: prices.length, applied: false };
  const fromMarket = Math.floor(median * DONATE_MARKET_RATIO);
  return { ceiling: Math.min(DONATE_MAX, fromMarket), median, sample: prices.length, applied: true };
}

// Everything a symbolic listing has to clear before it is created. Returns null when it passes.
function symbolicGuard(user, categoryId, price) {
  if (!user.verified) {
    return { status: 403, body: { error: 'verify your phone before posting a symbolic-price listing', next: 'POST /api/me/verify/start', field: 'verified' } };
  }
  const minAge = donateMinAgeDays();
  if (minAge > 0) {
    const row = db.prepare('SELECT created_at FROM users WHERE id=?').get(user.id);
    const made = row ? Date.parse(String(row.created_at).replace(' ', 'T') + 'Z') : NaN;
    const ageDays = Number.isFinite(made) ? (Date.now() - made) / 86400000 : minAge;
    if (ageDays < minAge) {
      return { status: 403, body: { error: 'this account is too new for a symbolic-price listing', days_left: Math.ceil(minAge - ageDays), field: 'account_age' } };
    }
  }
  const live = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND listing_type='donate' AND status IN ('active','pending')").get(user.id).c;
  if (live >= DONATE_ACTIVE_CAP) {
    return { status: 429, body: { error: 'symbolic listing limit reached', cap: DONATE_ACTIVE_CAP, field: 'symbolic_cap' } };
  }
  const { ceiling, median, sample } = symbolicCeiling(categoryId);
  if (price > ceiling) {
    return { status: 400, body: { error: 'symbolic price is too high', max: ceiling, median, sample, field: 'donate_price' } };
  }
  return null;
}

function validateListingBody(b) {
  const errors = [];
  if (!b.title || String(b.title).trim().length < 3 || String(b.title).trim().length > 120) errors.push('title');
  if (b.price === undefined || b.price === null || !Number.isFinite(Number(b.price)) || Number(b.price) < 0 || Number(b.price) > 1e9) errors.push('price');
  // A pound value with a fraction of a piastre cannot be stored: the column is REAL and the money trigger
  // multiplies it by 100, so 250.004 would become 25000.4 in the column that is supposed to hold piastres.
  // This is the same rule the counter-offer path already applies (money.js isWholePaisa); a price is a
  // money value, so it gets the same rule rather than a second, weaker one.
  else if (!isWholePaisa(Number(b.price))) errors.push('price');
  if (!b.category_id || !db.prepare('SELECT 1 FROM categories WHERE id=?').get(Number(b.category_id))) errors.push('category');
  if (b.condition && !CONDITIONS.includes(b.condition)) errors.push('condition');
  if (b.governorate && !GOVERNORATES.includes(b.governorate)) errors.push('governorate');
  if (b.listing_type !== undefined && !['sale', 'rent', 'donate'].includes(b.listing_type)) errors.push('listing_type');
  if (b.listing_type === 'donate') {
    const pr = Number(b.price);
    if (!Number.isInteger(pr) || pr < 1 || pr > DONATE_MAX) errors.push('donate_price');
  }
  if (b.listing_type === 'rent') {
    const slug = b.category_id ? (db.prepare('SELECT slug FROM categories WHERE id=?').get(Number(b.category_id)) || {}).slug : null;
    if (slug && !RENT_CATEGORIES.includes(slug)) errors.push('listing_type');
    if (!RENT_PERIODS.includes(b.rent_period)) errors.push('rent_period');
    if (b.rent_min !== undefined && b.rent_min !== null && (!Number.isInteger(Number(b.rent_min)) || Number(b.rent_min) < 1)) errors.push('rent_min');
    if (b.rent_max !== undefined && b.rent_max !== null && (!Number.isInteger(Number(b.rent_max)) || Number(b.rent_max) < 1)) errors.push('rent_max');
    if (b.rent_min && b.rent_max && Number(b.rent_max) < Number(b.rent_min)) errors.push('rent_max');
    // A deposit is a money value like the price, so it gets the price's rule: a fraction of a piastre
    // cannot be stored. It used to check only isNaN and >= 0, so 250.004 was accepted and the pounds
    // column held 250.004 while its twin held 25000 - two numbers for one deposit.
    if (b.rent_deposit !== undefined && b.rent_deposit !== null && (isNaN(Number(b.rent_deposit)) || Number(b.rent_deposit) < 0 || !isWholePaisa(Number(b.rent_deposit)))) errors.push('rent_deposit');
  }
  return errors;
}


// M59 wanted-match alerts: when a new listing matches an open wanted post (same category, within
// budget, and at least one significant shared normalized title token), notify the wanter.
// One place that decides what a stranger reads about a listing. The scam flag has to reach the BODY, not a
// badge in a list component: notify() stores title and body and pushes those same two strings, so a warning
// added at the render site is lost in the push. Every surface that quotes a listing to someone who has not
// seen it calls this, so the fifth surface gets the warning for free instead of being forgotten.
const RISKY_NOTE = '⚠️ الإعلان ده متبلّغ عنه كاحتمال نصب — خد بالك وماتدفعش قبل المعاينة';
function listingNotice(l, title, body) {
  return { title: l.risky ? `⚠️ ${title}` : title, body: l.risky ? `${body} · ${RISKY_NOTE}` : body };
}

function matchWantedPosts(listingId) {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(listingId);
  if (!l) return;
  const ltoks = new Set(normAr(l.title).split(' ').filter(w => w.length >= 3 && !AR_STOP.has(w)));
  if (!ltoks.size) return;
  // Compared on the piastre twins, not on the REAL pounds columns. This decides who is told about a
  // listing, so a wrong answer either notifies someone about something they cannot afford or hides
  // something they could. Note the sentinel: max_budget = 0 means "no budget stated", and
  // max_budget_minor is 0 for both that and a stated budget of zero - two different facts wearing the
  // same number - so the sentinel is read from the pounds column, where the difference is still visible.
  const wants = db.prepare("SELECT * FROM wanted_posts WHERE status='open' AND category_id=? AND user_id != ? AND (max_budget = 0 OR COALESCE(max_budget_minor, CAST(ROUND(max_budget * 100) AS INTEGER)) >= ?)")
    .all(l.category_id, l.user_id, Number.isInteger(l.price_minor) ? l.price_minor : Math.round(Number(l.price || 0) * 100));
  for (const w of wants) {
    const wtoks = normAr(w.title).split(' ').filter(t => t.length >= 3 && !AR_STOP.has(t));
    if (!wtoks.some(t => ltoks.has(t))) continue;
    const n = listingNotice(l, 'حاجة طلبتها اتنشرت دلوقتي 🎯',
      `«${l.title}» بـ ${l.price > 0 ? egp(l.price) : 'السعر عند الاتفاق'} — شبه طلبك «${w.title}»`);
    notify(w.user_id, 'wanted', n.title, n.body, `/listing/${l.id}`);
  }
}

app.post('/api/listings', auth, async (req, res) => {
  if (publishBlocked(req, res)) return;
  const recentAds = db.prepare("SELECT COUNT(*) c FROM listings WHERE user_id=? AND created_at > datetime('now','-1 hour')").get(req.user.id).c;
  if (!RL_OFF && recentAds >= 10) return res.status(429).json({ error: 'rate limited', retry: 'ساعة واحدة' });
  const b = req.body || {};
  const errors = validateListingBody(b);
  if (errors.length) return res.status(400).json({ error: 'invalid fields', fields: errors });
  if (b.listing_type === 'donate') {
    const guard = symbolicGuard(req.user, Number(b.category_id), Number(b.price));
    if (guard) return res.status(guard.status).json(guard.body);
  }
  const catSlug = db.prepare('SELECT slug FROM categories WHERE id=?').get(Number(b.category_id))?.slug || '';
  const av = validateAttrs(catSlug, b.attrs);
  if (!av.ok) return res.status(400).json({ error: 'invalid attrs', detail: av.error });
  let sani;
  try { sani = await sanitizeImageList(b.images, req.user.id, { checkPath: (url) => checkUploadedImagePath(req.user.id, url, UPLOADS_DIR) }); }
  catch (e) { if (isBusyError(e)) return queueFull(res); throw e; }
  if (!RL_OFF && sani.rateLimited) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
  if (sani.error) return res.status(sani.error.status).json(sani.error.body);
  const images = sani.images;
  // quota before anything is written: the account keeps what it has, it just cannot add more
  if (overQuota(req.user.id, dataUrlBytes(images))) return res.status(413).json(quotaBody(req.user.id));
  // Re-encode every data-URL image here, above the transaction. db.transaction takes a synchronous
  // callback, so an await inside it does not fail at runtime: it fails to parse, and the whole server
  // stops booting. That happened once; the boot check in tests/upload-guards.test.mjs exists because of it.
  const savedImages = new Map();
  for (const item of images) {
    if (typeof item === 'string' && item.startsWith('/uploads/')) continue;
    const savedName = await saveDataUrlImage(item, UPLOADS_DIR);
    if (savedName) savedImages.set(item, savedName);
  }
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
    // An image is either a data URL (the web client) or a path this server already produced through
    // POST /api/uploads (the mobile clients). The second kind used to be handed to saveDataUrlImage,
    // which returns null for anything that is not a data URL, so a photo uploaded from the phone was
    // silently dropped from the listing. The edit route always handled both; this one now does too.
    for (const item of images) {
      if (typeof item === 'string' && item.startsWith('/uploads/')) {
        // the row already exists: POST /api/uploads wrote it when the file arrived
        db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(id, item.slice('/uploads/'.length), pos++);
      } else {
        const fname = savedImages.get(item) || null; // re-encoded above, before the transaction
        if (fname) {
          db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(id, fname, pos++);
          recordMedia({ userId: req.user.id, kind: 'listing', key: '/uploads/' + fname, bytes: fileBytes(UPLOADS_DIR, fname), checksum: fileChecksum(UPLOADS_DIR, fname) });
        }
      }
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
    // This is the only money path that used to edit the number instead of refusing it: 250.004 was
    // rounded to 250.00 and the seller was notified of the rounded rate, so the renter's offer changed by
    // an amount they never saw. The rate is a money value like a price, and it is refused the same way.
    if (!isWholePaisa(rate)) return res.status(400).json({ error: 'proposed rate is not a whole number of piastres', fields: ['proposed_rate'] });
  }
  // The total has to be the rate times the periods it covers, exactly. It used to be
  // Math.round(rate * periods), so a rate of 250.75 over 3 periods stored 752 while rate_minor x periods
  // is 75,225 piastres: the request did not equal its own rate times its duration, and its two money
  // columns disagreed by a pound. Rounding once to the piastre and multiplying by an integer count keeps
  // rate, total and both minor twins exact, so the rounding happens where the money starts.
  const rateMinor = Math.round(rate * MINOR_PER_EGP);
  rate = rateMinor / MINOR_PER_EGP;
  const totalMinor = rateMinor * periods;
  const total = totalMinor / MINOR_PER_EGP;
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
    const n = listingNotice(l, `إعلان جديد يطابق بحثك «${ss.label}» 🔔`,
      `«${l.title}» بـ ${l.price > 0 ? egp(l.price) : 'السعر عند الاتفاق'}`);
    notify(ss.user_id, 'saved_search', n.title, n.body, `/listing/${l.id}`);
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
    // sanitizeImageList already judged every /uploads/ path (type, existence, ownership)
    let sani;
  try { sani = await sanitizeImageList(b.images, req.user.id, { checkPath: (url) => checkUploadedImagePath(req.user.id, url, UPLOADS_DIR) }); }
  catch (e) { if (isBusyError(e)) return queueFull(res); throw e; }
    if (!RL_OFF && sani.rateLimited) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
    if (sani.error) return res.status(sani.error.status).json(sani.error.body);
    b.images = sani.images;
    if (overQuota(req.user.id, dataUrlBytes(b.images))) return res.status(413).json(quotaBody(req.user.id));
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
  const typeChanged = newType !== l.listing_type;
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
    // every path here was already judged by sanitizeImageList above, so this only splits the list;
    // nothing is deleted until the whole list is known to be good
    const keep = b.images.slice(0, 8).map((x) => (typeof x === 'string' && x.startsWith('/uploads/') ? { path: x.replace('/uploads/', '') } : { data: x }));
    // Re-encode the new images BEFORE the write. An await between the DELETE and the INSERT let two
    // concurrent edits interleave on (listing_id, position) and produced UNIQUE constraint failures
    // (measured: 20 simultaneous edits -> 2x200 + 18x500). Encoding first makes the write synchronous,
    // so the transaction below cannot be interleaved.
    const ready = [];
    for (const item of keep) {
      if (item.path) { ready.push({ fname: item.path }); continue; }
      let fname = null;
      try { fname = await saveDataUrlImage(item.data, UPLOADS_DIR); }
      catch (e) { if (isBusyError(e)) return queueFull(res); throw e; }
      if (fname) ready.push({ fname, isNew: true });
    }
    db.transaction(() => {
      db.prepare('DELETE FROM listing_images WHERE listing_id=?').run(l.id);
      let pos = 0;
      for (const r of ready) {
        db.prepare('INSERT INTO listing_images(listing_id,filename,position) VALUES (?,?,?)').run(l.id, r.fname, pos++);
        if (r.isNew) recordMedia({ userId: req.user.id, kind: 'listing', key: '/uploads/' + r.fname, bytes: fileBytes(UPLOADS_DIR, r.fname), checksum: fileChecksum(UPLOADS_DIR, r.fname) });
      }
    })();
  }
  // price-drop alerts: everyone who favorited this active listing (except the seller) hears about a real price cut
  if (b.price !== undefined && l.status === 'active' && newPrice > 0 && l.price > 0 && newPrice < l.price) {
    const favs = db.prepare('SELECT user_id FROM favorites WHERE listing_id=? AND user_id != ?').all(l.id, l.user_id);
    const title = String(b.title ?? l.title).trim();
    for (const f of favs) {
      notify(f.user_id, 'price_drop', `السعر نزل 📉 «${title}»`,
        `من ${num(l.price, 'en')} لـ ${num(newPrice, 'en')} ج.م — إعلان في مفضلتك بقى أرخص`, `/listing/${l.id}`);
    }
  }
  if (typeChanged) {
    // switching a live listing between a real price and a symbolic price does not take effect in public:
    // the listing drops out of view and waits for an admin decision (POST /api/admin/listings/:id/status)
    db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, detail) VALUES (?,?,?,?,?)')
      .run(null, 'listing_type_change', 'listing', l.id, JSON.stringify({ from: l.listing_type, to: newType, by: req.user.id, status: l.status }))
      ;
    if (l.status === 'active') db.prepare("UPDATE listings SET status='pending', review_reason='type_change' WHERE id=?").run(l.id);
    return res.status(202).json({ ok: true, review: true, status: l.status === 'active' ? 'pending' : l.status, from: l.listing_type, to: newType });
  }
  res.json({ ok: true });
});

app.delete('/api/listings/:id', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  // A moderation case outlives the ad it is about. Deleting the row would null the case's listing_id
  // (reports.listing_id is ON DELETE SET NULL), so the queue would keep the reason and lose the ad.
  // Soft delete keeps the link: every read path filters `deleted_at IS NULL`, so the ad still leaves
  // the market for everyone; only the case keeps pointing at it.
  const openCases = db.prepare("SELECT COUNT(*) c FROM reports WHERE listing_id=? AND status='open'").get(l.id).c;
  if (openCases > 0) {
    db.prepare("UPDATE listings SET status='deleted', deleted_at=datetime('now') WHERE id=?").run(l.id);
    return res.json({ ok: true, soft: true, open_reports: openCases });
  }
  db.prepare('DELETE FROM listings WHERE id=?').run(l.id);
  res.json({ ok: true });
});

// ---------- sale cycle (migration 30) ----------
// A cycle token says only "these rows belong to the same sale cycle". It is minted when a cycle starts - a fresh
// offer, a direct mark-sold, or a repost of a sold listing - and copied onto the offers made in that cycle and the
// sale written for it. Existing rows are NULL = untracked and are never given a value: a listing may already have
// lost a sale to the old one-row-per-listing rule, so nothing stored can prove which cycle a row belongs to.
function cycleOf(listing) {
  return listing && listing.sale_cycle !== null && listing.sale_cycle !== undefined ? Number(listing.sale_cycle) : null;
}
function nextCycleToken(listingId) {
  const max = db.prepare('SELECT MAX(sale_cycle) AS m FROM sales WHERE listing_id=?').get(listingId).m;
  return (max === null || max === undefined ? 0 : Number(max)) + 1;
}
// Lazy: an untracked listing gets a token the first time something starts a cycle on it. Never reuses a token.
function mintCycle(listingId) {
  const l = db.prepare('SELECT id, sale_cycle FROM listings WHERE id=?').get(listingId);
  if (!l) return null;
  const existing = cycleOf(l);
  if (existing !== null) return existing;
  db.prepare('UPDATE listings SET sale_cycle=? WHERE id=? AND sale_cycle IS NULL').run(nextCycleToken(listingId), listingId);
  return cycleOf(db.prepare('SELECT sale_cycle FROM listings WHERE id=?').get(listingId));
}

app.post('/api/listings/:id/sold', auth, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  // A repeat of this request is a stable outcome: the sale row of the current cycle is returned as it stands,
  // nothing is rewritten and no second row is written.
  if (l.status === 'sold') {
    const existing = db.prepare('SELECT id, offer_id FROM sales WHERE listing_id=? AND sale_cycle IS ? ORDER BY id DESC LIMIT 1')
      .get(l.id, cycleOf(l));
    // The answer is the sale as it stands, link included: a retried handover must hand back the same
    // offer id it wrote the first time, or the buyer's confirmation has nothing to point at.
    return res.json({ ok: true, already: true, sale_id: existing ? existing.id : null, handover_offer_id: existing ? existing.offer_id : null });
  }
  if (!req.user.is_admin && ['hidden', 'rejected'].includes(l.status)) return res.status(403).json({ error: 'under moderation' });
  // P1: marking a listing sold is the seller's claim, so it moves no counter on its own. Passing a
  // buyer_id (the symbolic-price handover) opens an accepted record the buyer confirms.
  const buyerId = Number(req.body?.buyer_id) || null;
  // Optional: the cycle the caller believes it is acting on. A caller that does not send it keeps the old
  // behaviour (the status guards below), which cannot advance a cycle twice on its own.
  // Three states, not two. The field ABSENT means a caller that does not track cycles: it keeps the old
  // status guards. The field present but null means "I am looking at an ad that has no cycle yet", which is
  // what a page opened before the first sale sends - and that page must not be allowed to act after the ad
  // has been sold and relisted underneath it. Any other value is the cycle the caller believes it sees.
  const sentExpected = req.body ? Object.prototype.hasOwnProperty.call(req.body, 'expected_cycle') : false;
  const expected = !sentExpected ? undefined
    : (req.body.expected_cycle === null ? null : Number(req.body.expected_cycle));
  let handoverId = null;
  let saleId = null;
  let cycle = null;
  if (buyerId) {
    if (buyerId === l.user_id) return res.status(400).json({ error: 'buyer cannot be the owner' });
    const conv = db.prepare('SELECT id FROM conversations WHERE listing_id=? AND buyer_id=?').get(l.id, buyerId);
    if (!conv) return res.status(400).json({ error: 'no conversation with that buyer' });
  }
  const sellWithHandover = db.transaction(() => {
    // Re-read inside the write: the row that was checked a moment ago may already be sold by another request.
    const now = db.prepare('SELECT * FROM listings WHERE id=?').get(l.id);
    if (!now || now.status === 'sold') throw Object.assign(new Error('listing changed under us'), { code: 'CONFLICT' });
    if (expected !== undefined && cycleOf(now) !== expected) throw Object.assign(new Error('stale cycle'), { code: 'STALE_CYCLE' });
    cycle = mintCycle(l.id);
    let id = null;
    if (buyerId) {
      // The agreement written here copies the listing's price, and it used to do that with
      // `Number(l.price) || 0` - a write path that skipped the whole-piastre check its sibling at
      // POST /offers applies. A listing priced by the old code can still hold a fraction, and copying it
      // here would put a fractional agreement in the offers table. Refuse loudly instead: the seller
      // edits the price and presses again. A visible refusal is better than a silently wrong agreement.
      const soldPrice = Number(now.price) || 0;
      if (!isWholePaisa(soldPrice)) throw Object.assign(new Error('listing price is not a whole number of piastres'), { code: 'PRICE_NOT_WHOLE' });
      id = db.prepare("INSERT INTO offers(listing_id,buyer_id,seller_id,amount,status,handover,note,responded_at,sale_cycle) VALUES (?,?,?,?,'accepted',1,'تسليم بسعر رمزي',datetime('now'),?)")
        .run(l.id, buyerId, now.user_id, soldPrice, cycle).lastInsertRowid;
    }
    const upd = db.prepare("UPDATE listings SET status='sold', sold_at=datetime('now') WHERE id=? AND status<>'sold'").run(l.id);
    if (upd.changes !== 1) throw Object.assign(new Error('listing changed under us'), { code: 'CONFLICT' });
    // The sale row belongs here, in the same transaction as the status flip. This route is the button a
    // seller actually presses, and it knows no price: the row is written with price_minor NULL and
    // price_source 'unrecorded', so the dashboard counts the sale and reports the price as unknown instead
    // of showing nothing. When the seller named a buyer, the row carries the handover offer's id, so a later
    // confirmation can prove it is completing the same deal.
    db.prepare(`INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, sale_cycle)
      VALUES (?,?,?,?,NULL,'unrecorded',datetime('now'),?) ON CONFLICT(listing_id, sale_cycle) DO NOTHING`)
      .run(l.id, id, now.user_id, buyerId || null, cycle);
    saleId = db.prepare('SELECT id FROM sales WHERE listing_id=? AND sale_cycle=?').get(l.id, cycle).id;
    return id;
  });
  try {
    handoverId = sellWithHandover();
  } catch (e) {
    if (e.code === 'CONFLICT') return res.status(409).json({ error: 'listing changed, reload' });
    if (e.code === 'STALE_CYCLE') return res.status(409).json({ error: 'listing changed, reload' });
    if (e.code === 'PRICE_NOT_WHOLE') return res.status(400).json({ error: 'listing price is not a whole number of piastres', fields: ['price'] });
    throw e;
  }
  if (handoverId) notify(buyerId, 'deal', 'البائع سجّل تسليم الإعلان', `«${l.title}» — أكد الاستلام من صفحة العروض عشان الصفقة تتقفل.`, '/my/offers');
  res.json({ ok: true, handover_offer_id: handoverId, sale_id: saleId, cycle });
});

app.post('/api/listings/:id/repost', auth, (req, res) => {
  if (publishBlocked(req, res)) return;
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  // red-team: an owner could re-activate a listing the moderators hid or rejected, and sold/repost cycles farmed deals_completed
  if (!req.user.is_admin && ['hidden', 'rejected'].includes(l.status)) return res.status(403).json({ error: 'under moderation' });
  // Three states, not two. The field ABSENT means a caller that does not track cycles: it keeps the old
  // status guards. The field present but null means "I am looking at an ad that has no cycle yet", which is
  // what a page opened before the first sale sends - and that page must not be allowed to act after the ad
  // has been sold and relisted underneath it. Any other value is the cycle the caller believes it sees.
  const sentExpected = req.body ? Object.prototype.hasOwnProperty.call(req.body, 'expected_cycle') : false;
  const expected = !sentExpected ? undefined
    : (req.body.expected_cycle === null ? null : Number(req.body.expected_cycle));
  let out;
  try {
    out = db.transaction(() => {
    const now = db.prepare('SELECT * FROM listings WHERE id=?').get(l.id);
    if (!now) throw Object.assign(new Error('gone'), { code: 'GONE' });
    if (expected !== undefined && cycleOf(now) !== expected) throw Object.assign(new Error('stale cycle'), { code: 'STALE_CYCLE' });
    if (now.status === 'sold') {
      // A sold listing comes back as a NEW sale cycle: a different token, never the one the sold row carries.
      const token = nextCycleToken(l.id);
      const moved = db.prepare("UPDATE listings SET status='active', sold_at=NULL, created_at=datetime('now'), stale_notified=0, sale_cycle=? WHERE id=? AND status='sold'").run(token, l.id);
      // A conditional UPDATE that matches nothing would report a new cycle while the row kept its old one, and
      // the caller would act on a listing that never moved. Refuse instead of answering with a cycle nobody has.
      if (moved.changes !== 1) throw Object.assign(new Error('repost matched no row'), { code: 'STALE_CYCLE' });
      return { ok: true, cycle: token, new_cycle: true };
    }
    if (now.status !== 'active') {
      // Any other status comes back as the same ad on the SAME token: restoring a hidden listing is not a new
      // sale, and a rented listing that returns to the feed is not one either. Live negotiations stay live.
      db.prepare("UPDATE listings SET status='active' WHERE id=? AND status<>'active'").run(l.id);
      return { ok: true, cycle: cycleOf(now), new_cycle: false };
    }
    // Already active: this is the RENEW action, not a no-op. It refreshes the ad and clears the "old ad"
    // reminder, which is what the stale sweep asks the owner to do, and it advances no cycle - a repeated
    // press renews twice and still belongs to the same sale cycle.
    db.prepare("UPDATE listings SET created_at=datetime('now'), stale_notified=0 WHERE id=?").run(l.id);
    return { ok: true, renewed: true, cycle: cycleOf(now), new_cycle: false };
    })();
  } catch (e) {
    // The two ways this write loses a race are answers, not crashes: the page is older than the listing.
    if (e.code === 'STALE_CYCLE') return res.status(409).json({ error: 'listing changed, reload' });
    if (e.code === 'GONE') return res.status(404).json({ error: 'not found' });
    throw e;
  }
  res.json(out);
});

app.post('/api/listings/:id/feature', auth, (req, res) => {
  // DEMO promotion: no payment processed; labeled demo in the UI.
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.user_id !== req.user.id && !req.user.is_admin) return res.status(403).json({ error: 'forbidden' });
  // a symbolic listing buys no visibility: promotion is refused here, not only hidden in the UI
  if (l.listing_type === 'donate') return res.status(400).json({ error: 'symbolic-price listings cannot be promoted', field: 'listing_type' });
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
  const rows = db.prepare('SELECT l.* FROM favorites f JOIN listings l ON l.id=f.listing_id WHERE f.user_id=? AND l.deleted_at IS NULL ORDER BY f.created_at DESC').all(req.user.id);
  res.json({ listings: rows.map(l => listingCard(l, req.user.id)) });
});

app.get('/api/my/listings', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM listings WHERE user_id=? AND deleted_at IS NULL ORDER BY created_at DESC').all(req.user.id);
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

  // Revenue is measured from sale rows, and from nothing else (migration 25, agreed spec). Not from a
  // listing price: a 3,500 offer accepted on a 5,000 listing used to read as 5,000 here, which overstated
  // every negotiated sale. Not from an accepted offer either: an agreement is not a sale, and an offer
  // mutates. A sale row is written once, when the buyer confirms receipt.
  //
  // A sale with no recorded price is counted and reported as unknown, never valued at the asking price.
  // That is why the sum and the count are separate queries: `SUM(price_minor)` skips the NULL rows, so the
  // total is honest and `sold_unknown_price` is what stops the gap from being invisible.
  const sales = db.prepare(`
    SELECT COUNT(*) AS n,
           COALESCE(SUM(price_minor), 0) AS minor,
           COALESCE(SUM(CASE WHEN price_minor IS NULL THEN 1 ELSE 0 END), 0) AS unknown,
           COALESCE(SUM(CASE WHEN price_minor IS NOT NULL THEN 1 ELSE 0 END), 0) AS priced
      FROM sales WHERE seller_id = ?`).get(uid);
  const soldRevenue = sales.minor / 100;
  // The average is over the sales whose price is KNOWN. Dividing the total by every sale counted the
  // unknown ones as zero: one sale at 3,500 plus one with no price read as an average of 1,750, when the
  // honest answer is 3,500 and a note that one sale has no recorded price. With no priced sale at all the
  // answer is null - "no average yet" - rather than 0, which reads as a real price of zero.
  const soldAvg = sales.priced ? Math.round(sales.minor / sales.priced) / 100 : null;
  // Summed in piastres. `total` is REAL pounds and the sum was rounded to whole pounds for the dashboard,
  // so 18,711.58 EGP of rental income reported as 18,712 - a lie small enough that nobody ever subtracts it
  // and wrong all the same. The twin column already exists and the trigger keeps it in step.
  const rental = db.prepare(`
    SELECT COUNT(*) c,
           COALESCE(SUM(COALESCE(r.total_minor, CAST(ROUND(r.total * 100) AS INTEGER))),0) sum_minor
      FROM rent_requests r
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
    revenue: { sold_total: soldRevenue, sold_count: sales.n, sold_priced_count: sales.priced, sold_unknown_price: sales.unknown, sold_avg: soldAvg,
      // exact pounds for the existing client, and the integer the number actually comes from
      rental_total: rental.sum_minor / 100, rental_total_minor: rental.sum_minor, rental_count: rental.c },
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
  // P1: a symbolic-price listing asks the seller to confirm the price before any handover.
  if (l.listing_type === 'donate' && !conv.symbolic_asked_at) {
    db.prepare("UPDATE conversations SET symbolic_asked_at=datetime('now') WHERE id=?").run(conv.id);
    conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(conv.id);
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
  // Same rule as /api/my/offers: only a row on the listing's current tracked cycle can be acted on; everything
  // else is history and renders read-only.
  const liveCycle = cycleOf(l);
  const offersWithState = offers.map((o) => ({
    ...o,
    // same split as /api/my/offers: respondable = current cycle (decline/withdraw still allowed),
    // actionable = current cycle AND the ad is still active (accept/counter/confirm)
    respondable: o.sale_cycle !== null && o.sale_cycle !== undefined && liveCycle !== null && Number(o.sale_cycle) === liveCycle,
    actionable: !!l && l.status === 'active' && o.sale_cycle !== null && o.sale_cycle !== undefined && liveCycle !== null && Number(o.sale_cycle) === liveCycle,
  }));
  res.json({
    messages: msgs, offers: offersWithState,
    listing: l ? listingCard(l, req.user.id) : null,
    other_party: sellerSummary(otherId),
    role: c.buyer_id === req.user.id ? 'buyer' : 'seller',
    symbolic: l && l.listing_type === 'donate' ? { asked_at: c.symbolic_asked_at || null, answer: c.symbolic_answer || '' } : null,
    my_last_read_id: (c.buyer_id === req.user.id ? c.buyer_last_read_id : c.seller_last_read_id) || 0,
    other_last_read_id: (c.buyer_id === req.user.id ? c.seller_last_read_id : c.buyer_last_read_id) || 0,
    handover: db.prepare('SELECT id,status,buyer_confirmed_at FROM offers WHERE listing_id=? AND handover=1 AND buyer_id=? ORDER BY id DESC LIMIT 1').get(c.listing_id, c.buyer_id) || null,
    blocked: isBlocked(c.buyer_id, c.seller_id),
    i_blocked: !!db.prepare('SELECT 1 FROM blocks WHERE blocker_id=? AND blocked_id=?').get(req.user.id, otherId),
  });
});

// P1: the buyer answers the symbolic-price question. "no" pulls the listing out of the section
// immediately and puts it in front of a moderator; "yes" is the first half of the two-party
// confirmation (the second half is the buyer confirming the handover).
app.post('/api/conversations/:id/symbolic', auth, (req, res) => {
  const c = getConvForUser(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const l = db.prepare('SELECT * FROM listings WHERE id=?').get(c.listing_id);
  if (!l || l.listing_type !== 'donate') return res.status(400).json({ error: 'not a symbolic-price listing' });
  if (c.buyer_id !== req.user.id) return res.status(403).json({ error: 'only the buyer answers' });
  const answer = req.body?.answer === 'no' ? 'no' : req.body?.answer === 'yes' ? 'yes' : null;
  if (!answer) return res.status(400).json({ error: 'answer must be yes or no' });
  if (c.symbolic_answer) return res.status(409).json({ error: 'already answered', answer: c.symbolic_answer });
  db.prepare("UPDATE conversations SET symbolic_answer=?, symbolic_asked_at=COALESCE(symbolic_asked_at, datetime('now')) WHERE id=?").run(answer, c.id);
  if (answer === 'no') {
    db.prepare("UPDATE listings SET status='hidden' WHERE id=? AND status='active'").run(l.id);
    notify(l.user_id, 'security', 'إعلانك خرج من قسم «بسعر رمزي»', 'المشتري قال إن السعر مش رمزي. الإعلان اتحوّل للمراجعة، ولو اتأكدت المخالفة هيتطبق سلّم الحظر.', '');
  } else {
    notify(l.user_id, 'symbolic', 'المشتري أكد إن السعر رمزي ✅', `على «${l.title}»`, '/listing/' + l.id);
  }
  res.json({ ok: true, answer });
});

app.post('/api/conversations/:id/messages', auth, async (req, res) => {
  const c = getConvForUser(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  let body = String(req.body?.body || '').trim();
  let uploadedName = null;
  // image message: client sends {image: dataUrl}; we save it and store the /uploads path as the body
  if (!body && typeof req.body?.image === 'string') {
    if (!RL_OFF && !uploadRateOk(req.user.id)) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
    if (overQuota(req.user.id, dataUrlBytes([req.body.image]))) return res.status(413).json(quotaBody(req.user.id));
    let clean;
    try { clean = await sanitizeDataUrl(req.body.image); }
    catch (e) { if (isBusyError(e)) return queueFull(res); throw e; }
    let fname = null;
    try { fname = clean ? await saveDataUrlImage(clean, CHAT_MEDIA_DIR) : null; }
    catch (e) { if (isBusyError(e)) return queueFull(res); throw e; }
    if (!fname) return res.status(400).json({ error: 'invalid image' });
    body = '/chat-media/' + fname;
    uploadedName = fname;
  }
  if (!body) return res.status(400).json({ error: 'empty message' });
  // a chat photo path can only be posted by the account that uploaded it: otherwise anyone who
  // learns a filename could attach somebody else's photo to their own conversation
  // a path this request just wrote is by definition the sender's own file; anything else has to be
  if (body.startsWith('/chat-media/') && !(uploadedName && body === '/chat-media/' + uploadedName) && !ownsMedia(req.user.id, body)) {
    return res.status(403).json({ error: 'not your file' });
  }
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
  let mid;
  try {
    mid = tx();
    // one write, with the ids that only exist now: the cleanup job finds a chat file's conversation
    // from this row instead of scanning messages.body on every sweep. It runs for every chat path,
    // not only the one this request uploaded: the mobile client uploads first (?kind=chat) and then
    // sends the path, and that row used to stay without its message forever.
    if (body.startsWith('/chat-media/')) {
      const chatName = body.slice('/chat-media/'.length);
      recordMedia({ userId: req.user.id, kind: 'chat', key: body, bytes: fileBytes(CHAT_MEDIA_DIR, chatName), checksum: fileChecksum(CHAT_MEDIA_DIR, chatName), messageId: Number(mid), conversationId: c.id });
    }
  } catch (e) {
    // the file is already on disk. If the message could not be written, the row still has to exist,
    // or the file becomes exactly the unrecorded file this inventory was built to prevent.
    if (uploadedName) recordMedia({ userId: req.user.id, kind: 'chat', key: body, bytes: fileBytes(CHAT_MEDIA_DIR, uploadedName), checksum: fileChecksum(CHAT_MEDIA_DIR, uploadedName) });
    throw e;
  }
  const other = c.buyer_id === req.user.id ? c.seller_id : c.buyer_id;
  const notifBody = body.startsWith('/chat-media/') ? '📷 صورة' : body.slice(0, 120);
  notify(other, 'message', `رسالة جديدة من ${req.user.name}`, notifBody, `/chat/${c.id}`);
  // live channel: both sides get it, so the sender's other devices stay in sync too
  const evt = {
    conversation_id: c.id, message_id: Number(mid), sender_id: req.user.id, sender_name: req.user.name,
    is_image: body.startsWith('/chat-media/'), body: body.startsWith('/chat-media/') ? '' : body.slice(0, 200),
    created_at: new Date().toISOString(),
  };
  publish(other, 'message', evt);
  publish(req.user.id, 'message', evt);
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
  // Same rule as the counter and the listing price: an offer is a money value, and a fraction of a piastre
  // cannot be stored, so 250.004 is refused here instead of being written to the pound column and rounded
  // into the paisa column by a trigger.
  if (!isWholePaisa(amount)) return res.status(400).json({ error: 'invalid amount', fields: ['amount'] });
  // Both live states block a new offer: `pending` is the buyer's own offer waiting on the seller, and
  // `counter_pending` is the seller's counter waiting on the buyer. Either way the buyer has a move to make
  // on the row they already have, and a second offer would leave two live proposals on one listing.
  // A fresh offer starts a tracked cycle on an untracked listing, so a negotiation can begin before any repost.
  let id;
  try {
    id = db.transaction(() => {
      const cycle = mintCycle(l.id);
      // Only a live offer in the CURRENT cycle blocks. An untracked legacy row is read-only history and must not
      // trap this buyer forever - they cannot clear it themselves.
      const pending = db.prepare("SELECT 1 FROM offers WHERE listing_id=? AND buyer_id=? AND status IN ('pending','counter_pending') AND sale_cycle = ?")
        .get(l.id, req.user.id, cycle);
      if (pending) throw Object.assign(new Error('pending offer'), { code: 'PENDING' });
      // ensure a conversation exists so the offer appears in the chat thread
      db.prepare('INSERT OR IGNORE INTO conversations(listing_id,buyer_id,seller_id) VALUES (?,?,?)').run(l.id, req.user.id, l.user_id);
      return db.prepare('INSERT INTO offers(listing_id,buyer_id,seller_id,amount,note,sale_cycle) VALUES (?,?,?,?,?,?)')
        .run(l.id, req.user.id, l.user_id, amount, String(req.body?.note || '').slice(0, 300), cycle).lastInsertRowid;
    })();
  } catch (e) {
    if (e.code === 'PENDING') return res.status(409).json({ error: 'you already have a pending offer' });
    throw e;
  }
  notify(l.user_id, 'offer', `عرض جديد على «${l.title}»`, `${req.user.name} عرض ${egp(amount)}`, '/my/offers');
  res.status(201).json({ id });
});

app.get('/api/my/offers', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT o.*, l.title AS listing_title, l.price AS listing_price, l.status AS listing_status,
           l.sale_cycle AS listing_cycle
    FROM offers o JOIN listings l ON l.id=o.listing_id
    WHERE o.buyer_id=? OR o.seller_id=? ORDER BY o.id DESC`).all(req.user.id, req.user.id);
  res.json({
    offers: rows.map(o => ({
      ...o,
      // Two questions, two flags. `respondable`: the row belongs to the listing's current tracked cycle, so the
      // parties can still close it out (decline / withdraw) - that stays true even after the ad is sold, because
      // leaving a live negotiation with no way to end it is worse than the ad closing. `actionable`: the row can
      // still MOVE the deal (accept, counter, confirm), which needs the ad to be active as well. A direct
      // mark-sold on a listing with a pending offer shares the offer's cycle, so the cycle alone would leave an
      // accept button on a sold ad. Everything outside both flags is history (docs/gaps.md item 12).
      respondable: o.sale_cycle !== null && o.sale_cycle !== undefined && o.listing_cycle !== null
        && o.listing_cycle !== undefined && Number(o.sale_cycle) === Number(o.listing_cycle),
      actionable: o.listing_status === 'active' && o.sale_cycle !== null && o.sale_cycle !== undefined
        && o.listing_cycle !== null && o.listing_cycle !== undefined && Number(o.sale_cycle) === Number(o.listing_cycle),
      role: o.buyer_id === req.user.id ? 'buyer' : 'seller',
      other_party: sellerSummary(o.buyer_id === req.user.id ? o.seller_id : o.buyer_id),
    }))
  });
});

app.post('/api/offers/:id/respond', auth, (req, res) => {
  const o = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  const action = req.body?.action;
  // A row that cannot be tied to the listing's current cycle is history: it stays visible, and nobody acts on it.
  // Untracked legacy rows cannot even be withdrawn or declined, because who proposed them is not stored either.
  const liveListing = db.prepare('SELECT id, status, sale_cycle FROM listings WHERE id=?').get(o.listing_id);
  if (o.sale_cycle === null || o.sale_cycle === undefined || !liveListing
      || liveListing.sale_cycle === null || Number(o.sale_cycle) !== Number(liveListing.sale_cycle)) {
    return res.status(409).json({ error: 'legacy offer - read-only' });
  }
  // `offers` records the parties, not the direction: buyer_id and seller_id say who is who, never who
  // proposed. So the direction comes from the status. `pending` is a proposal by the buyer, waiting on the
  // seller; `counter_pending` is a proposal by the seller, waiting on the buyer. Every branch below reads
  // the status instead of assuming the seller is the one deciding, which is what made a seller's own
  // counter unanswerable by the buyer and answerable by the seller who wrote it.
  if (o.status !== 'pending' && o.status !== 'counter_pending') return res.status(400).json({ error: 'offer already answered' });
  const proposerId = o.status === 'pending' ? o.buyer_id : o.seller_id;
  const responderId = o.status === 'pending' ? o.seller_id : o.buyer_id;
  if (req.user.id !== proposerId && req.user.id !== responderId) return res.status(403).json({ error: 'forbidden' });

  if (action === 'withdraw') {
    // only the side that proposed the row can take it back
    if (req.user.id !== proposerId) return res.status(403).json({ error: 'forbidden' });
    db.prepare("UPDATE offers SET status='withdrawn', responded_at=datetime('now') WHERE id=?").run(o.id);
    notify(o.seller_id, 'offer', 'عرض اتسحب', `${req.user.name} سحب عرضه على الإعلان`, '/my/offers');
    return res.json({ ok: true, status: 'withdrawn' });
  }
  // accept, decline and counter belong to the side being asked, whichever side that is
  if (req.user.id !== responderId) return res.status(403).json({ error: 'forbidden' });
  const offerListing = db.prepare('SELECT title FROM listings WHERE id=?').get(o.listing_id);
  if (action === 'accept') {
    const ls = db.prepare('SELECT status FROM listings WHERE id=?').get(o.listing_id);
    if (!ls || ls.status !== 'active') return res.status(409).json({ error: 'listing not active' });
    let closedByThisAccept = [];
    const tx = db.transaction(() => {
      // Re-read the listing inside the write: it must still be active on the same cycle as the offer.
      const fresh = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(o.listing_id);
      if (!fresh || fresh.status !== 'active' || Number(fresh.sale_cycle) !== Number(o.sale_cycle)) {
        throw Object.assign(new Error('listing moved'), { code: 'MOVED' });
      }
      db.prepare("UPDATE offers SET status='accepted', responded_at=datetime('now') WHERE id=?").run(o.id);
      // the other people who offered on this ad are closed out in the same write: one ad, one deal - and only
      // the offers of this cycle, so an older cycle's rows are left exactly as they are
      closedByThisAccept = db.prepare("SELECT id, buyer_id FROM offers WHERE listing_id=? AND sale_cycle=? AND status IN ('pending','counter_pending') AND id!=?").all(o.listing_id, o.sale_cycle, o.id);
      db.prepare("UPDATE offers SET status='declined', responded_at=datetime('now') WHERE listing_id=? AND sale_cycle=? AND status IN ('pending','counter_pending') AND id!=?").run(o.listing_id, o.sale_cycle, o.id);
      db.prepare("UPDATE listings SET status='sold', sold_at=datetime('now') WHERE id=?").run(o.listing_id);
      // P1: accepting an offer closes the listing but no longer moves deals_completed. The counter
      // moves once, when the buyer confirms receipt (/api/offers/:id/confirm).
    });
    try { tx(); } catch (e) {
      if (e.code === 'MOVED') return res.status(409).json({ error: 'listing not active' });
      throw e;
    }
    notify(proposerId, 'deal', `عرضك اتقبل! 🎉`, `اتفقت على «${offerListing?.title}» بـ ${egp(o.counter_amount ?? o.amount)} — اتقابلوا في مكان عام`, `/listing/${o.listing_id}`);
    // a person whose offer was closed because someone else's was accepted hears why, not silence
    for (const other of closedByThisAccept) {
      notify(other.buyer_id, 'offer', 'الإعلان خلص', `«${offerListing?.title}» اتفق عليه البائع مع حد تاني، فعرضك اتقفل — شوف إعلانات تانية`, '/my/offers');
    }
    return res.json({ ok: true, status: 'accepted', deal_price: o.counter_amount ?? o.amount, closed_others: closedByThisAccept.length });
  }
  if (action === 'decline') {
    db.prepare("UPDATE offers SET status='declined', responded_at=datetime('now') WHERE id=?").run(o.id);
    notify(proposerId, 'offer', 'عرضك اترفض', `العرض على «${offerListing?.title}» اترفض`, `/listing/${o.listing_id}`);
    return res.json({ ok: true, status: 'declined' });
  }
  if (action === 'counter') {
    // A counter moves the deal, so it needs a live ad - the same rule accept applies. Decline and withdraw do
    // not: closing a negotiation on an ad that just sold is exactly what those two are for.
    const ls = db.prepare('SELECT status FROM listings WHERE id=?').get(o.listing_id);
    if (!ls || ls.status !== 'active') return res.status(409).json({ error: 'listing not active' });
    const counter = Number(req.body?.counter_amount);
    if (!Number.isFinite(counter) || counter <= 0 || counter > 1e9) return res.status(400).json({ error: 'invalid counter' });
    // Two rules this route never had, both about the money column rather than the screen. A counter is an
    // amount, so it has to be whole piastres: 250.004 was accepted and stored 250.004 in the pound column
    // while counter_amount_minor held 25,000 - two different numbers for one agreement. And a counter is a
    // raise on the offer the seller just received, so a number at or below it is a mistake rather than a
    // negotiation, and the buyer would be notified of a counter that lowers their own offer.
    if (!isWholePaisa(counter)) return res.status(400).json({ error: 'invalid counter', fields: ['counter_amount'] });
    // The direction flips with the status. A seller answering a buyer's offer must raise it; a buyer
    // answering the seller's counter must come in under it. One rule per direction, and the row being
    // answered is the reference in both cases.
    if (o.status === 'pending' && counter <= Number(o.amount)) return res.status(400).json({ error: 'counter must exceed the offer', offer: o.amount });
    if (o.status === 'counter_pending' && counter >= Number(o.amount)) return res.status(400).json({ error: 'counter must be below the asking price', offer: o.amount });
    // The id comes from the insert itself. It used to be read back as "the newest offer on this listing",
    // which is a different question: another offer landing on the same listing between the insert and the
    // read would have been named as the counter, and the seller would be handed someone else's row. In this
    // process the two statements cannot interleave (one Node thread, synchronous better-sqlite3), so the
    // wrong answer was unreachable - but a value read from the table instead of from the thing just written
    // is the same shape as a count that counts writes, and it stops being unreachable the day the insert
    // moves behind an await or the app runs two processes.
    let newId = null;
    const tx = db.transaction(() => {
      db.prepare("UPDATE offers SET status='countered', counter_amount=?, responded_at=datetime('now') WHERE id=?").run(counter, o.id);
      // The new row's status says who proposed it and therefore who decides next: the seller's counter is
      // `counter_pending` (the buyer decides), the buyer's counter back is `pending` (the seller decides).
      // The note stays on the seller's counter because migration 27 uses it, with the counter_amount it
      // matches, to relabel the rows this shape wrote before the status existed.
      const bySeller = o.status === 'pending';
      // A counter inherits the cycle of the offer it answers: it is the same negotiation.
      newId = db.prepare('INSERT INTO offers(listing_id,buyer_id,seller_id,amount,note,status,sale_cycle) VALUES (?,?,?,?,?,?,?)')
        .run(o.listing_id, o.buyer_id, o.seller_id, counter, bySeller ? 'عرض مضاد من البائع' : '', bySeller ? 'counter_pending' : 'pending', o.sale_cycle).lastInsertRowid;
    });
    tx();
    // The notification says what the person can do, not only what happened: a counter they cannot answer
    // is the state this change exists to end.
    if (o.status === 'pending') notify(o.buyer_id, 'offer', 'البائع فاصل 🔄', `عرض مضاد على «${offerListing?.title}»: ${egp(counter)} — افتح عروضك وقرر`, '/my/offers');
    else notify(o.seller_id, 'offer', 'عرض مضاد من المشتري 🔄', `«${offerListing?.title}»: ${egp(counter)} — افتح عروضك وقرر`, '/my/offers');
    return res.json({ ok: true, status: 'countered', new_offer_id: newId });
  }
  res.status(400).json({ error: 'unknown action' });
});

// P1: the buyer confirms the handover. Only this moves deals_completed, for both sides, once.
app.post('/api/offers/:id/confirm', auth, (req, res) => {
  const o = db.prepare('SELECT * FROM offers WHERE id=?').get(req.params.id);
  if (!o) return res.status(404).json({ error: 'not found' });
  if (o.buyer_id !== req.user.id) return res.status(403).json({ error: 'only the buyer confirms receipt' });
  // The state checks happen ONCE, inside the write transaction below, against rows read there. Checking them
  // here as well would mean two answers to one question, and the one that matters is the one taken under the
  // same lock as the writes it guards: a second confirmation arriving between the read and the write must be
  // refused by the transaction, not by a check that already passed.
  // The sale row is written HERE, in the same transaction as the counter, so the two are both or neither.
  // The price is copied from the offer rather than referenced: an offer mutates (it can be countered or
  // withdrawn) and a sale is a record of what happened, so reading it later would let the past change.
  // A row with no price is possible and honest - price_minor NULL with price_source 'unrecorded' - and the
  // schema refuses any other combination.
  const priceMinor = Number.isInteger(o.amount_minor) ? o.amount_minor : (Number.isFinite(o.amount) ? Math.round(o.amount * 100) : null);
  const tx = db.transaction(() => {
    const fresh = db.prepare('SELECT status, sale_cycle, buyer_confirmed_at FROM offers WHERE id=?').get(o.id);
    const live = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(o.listing_id);
    // Same rule as respond: an untracked or older-cycle offer cannot complete anything.
    if (!fresh || fresh.sale_cycle === null || fresh.sale_cycle === undefined || !live
        || live.sale_cycle === null || Number(fresh.sale_cycle) !== Number(live.sale_cycle)) {
      throw Object.assign(new Error('legacy offer'), { code: 'LEGACY' });
    }
    if (fresh.status !== 'accepted') throw Object.assign(new Error('not accepted'), { code: 'NOT_ACCEPTED' });
    // A retry finds this set and stops before any counter moves: the sale row and both deal counters are
    // written below, in this same transaction, so refusing here leaves them exactly as the first run left them.
    if (fresh.buyer_confirmed_at) throw Object.assign(new Error('already confirmed'), { code: 'ALREADY' });
    db.prepare("UPDATE offers SET buyer_confirmed_at=datetime('now') WHERE id=?").run(o.id);
    db.prepare('UPDATE users SET deals_completed=deals_completed+1 WHERE id IN (?,?)').run(o.seller_id, o.buyer_id);
    // The confirmation is where the price becomes known, so it is where an unrecorded row gets its price -
    // and only there. `DO NOTHING` left the row `/sold` wrote (price_minor NULL, 'unrecorded') exactly as it
    // was, so the ordinary path - seller names the buyer, buyer confirms - produced a sale the product could
    // never price: the agreed amount sat in `offers` and the seller's revenue read 0 for it, forever, because
    // nothing in the application ever updates a sales row. The WHERE makes this idempotent and makes it
    // unable to overwrite a price that was already accepted: it fills an unrecorded row exactly once.
    // Re-read the listing inside the transaction: the confirmation must belong to the cycle the listing is on.
    const still = db.prepare('SELECT sale_cycle FROM listings WHERE id=?').get(o.listing_id);
    if (!still || Number(still.sale_cycle) !== Number(o.sale_cycle)) throw Object.assign(new Error('stale cycle'), { code: 'MOVED' });
    // Takeover is allowed only when the placeholder names THIS offer - the stored handover link. An unlinked
    // placeholder (a seller's own sale with no buyer named) is never taken: a different transaction would be
    // overwriting the first sale, which is the defect this change exists to end.
    db.prepare(`INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, sale_cycle)
      VALUES (?,?,?,?,?,?,datetime('now'),?)
      ON CONFLICT(listing_id, sale_cycle) DO UPDATE SET
        buyer_id=excluded.buyer_id, price_minor=excluded.price_minor,
        price_source=excluded.price_source, confirmed_at=excluded.confirmed_at
      WHERE sales.price_source='unrecorded' AND sales.offer_id IS NOT NULL AND sales.offer_id = excluded.offer_id`)
      .run(o.listing_id, o.id, o.seller_id, o.buyer_id, priceMinor, priceMinor === null ? 'unrecorded' : 'accepted_offer', o.sale_cycle);
    // The upsert above can legitimately write nothing (its WHERE refuses a row that is not this offer's).
    // A confirmation that reports success while the sale row says something else would be a silent no-op,
    // so read the row back and refuse loudly instead. Throwing rolls the counters above back with it.
    const wrote = db.prepare('SELECT offer_id FROM sales WHERE listing_id=? AND sale_cycle=?').get(o.listing_id, o.sale_cycle);
    if (!wrote || Number(wrote.offer_id) !== Number(o.id)) throw Object.assign(new Error('sale already recorded'), { code: 'NOT_OURS' });
  });
  try { tx(); } catch (e) {
    if (e.code === 'MOVED') return res.status(409).json({ error: 'listing changed, reload' });
    if (e.code === 'NOT_OURS') return res.status(409).json({ error: 'this sale is already recorded' });
    if (e.code === 'LEGACY') return res.status(409).json({ error: 'legacy offer - read-only' });
    if (e.code === 'NOT_ACCEPTED') return res.status(409).json({ error: 'offer is not an accepted deal' });
    if (e.code === 'ALREADY') return res.status(409).json({ error: 'already confirmed' });
    throw e;
  }
  const l = db.prepare('SELECT title FROM listings WHERE id=?').get(o.listing_id);
  notify(o.seller_id, 'deal', 'المشتري أكد الاستلام ✅', `«${l?.title || ''}» اتقفلت، والصفقة اتضافت لعدّاد الطرفين.`, '/listing/' + o.listing_id);
  res.json({ ok: true, confirmed: true });
});

// ---------- ratings ----------
app.post('/api/ratings', auth, (req, res) => {
  const { ratee_id, listing_id, stars, comment } = req.body || {};
  const s = Number(stars);
  if (!ratee_id || !listing_id || !(s >= 1 && s <= 5)) return res.status(400).json({ error: 'invalid rating' });
  if (Number(ratee_id) === req.user.id) return res.status(400).json({ error: 'cannot rate yourself' });
  // red-team: only people who actually dealt with each other on that listing can rate (blocks drive-by fake reviews and review bombing)
  {
    // P0 fix: this used to accept any conversation or any offer, so a stranger could open a chat
    // and rate the seller one star. Only a closed deal on this listing counts now.
    const lid = Number(listing_id), rid = Number(ratee_id);
    if (!hasClosedDeal(req.user.id, rid, lid)) return res.status(403).json({ error: 'no closed deal with this user on this listing' });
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
  // a listing the owner deleted is not reportable: nobody can open it, so a case about it only
  // fills the moderation queue with something that cannot be acted on
  const about = listing_id ? db.prepare('SELECT id, title FROM listings WHERE id=? AND deleted_at IS NULL').get(Number(listing_id)) : null;
  if ((listing_id && !about) || (reported_user_id && !db.prepare('SELECT 1 FROM users WHERE id=?').get(Number(reported_user_id))))
    return res.status(404).json({ error: 'target not found' });
  if (reported_user_id && Number(reported_user_id) === req.user.id) return res.status(400).json({ error: 'cannot report yourself' });
  if (db.prepare("SELECT 1 FROM reports WHERE reporter_id=? AND IFNULL(listing_id,0)=? AND IFNULL(reported_user_id,0)=? AND reason=? AND status='open'").get(req.user.id, Number(listing_id) || 0, Number(reported_user_id) || 0, String(reason).slice(0, 100)))
    return res.status(409).json({ error: 'already reported' });
  const id = db.prepare('INSERT INTO reports(reporter_id,listing_id,reported_user_id,listing_title,reason,details) VALUES (?,?,?,?,?,?)')
    .run(req.user.id, listing_id || null, reported_user_id || null, about ? String(about.title).slice(0, 200) : null, String(reason).slice(0, 100), String(details || '').slice(0, 1000)).lastInsertRowid;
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
app.get('/api/wanted', maybeAuth, (req, res) => {
  const { q, category } = req.query;
  const where = ["w.status='open'"];
  const params = [];
  // % and _ are LIKE wildcards. Unescaped they matched everything: «%» returned every post and «_»
  // did the same. The main search closed this when it moved off LIKE; this table still matched with
  // them, so it is closed here too, with the same escape the suggest path already uses.
  if (q) {
    const pat = `%${String(q).replace(/[%_\\]/g, (m) => '\\' + m)}%`;
    where.push("(w.title LIKE ? ESCAPE '\\' OR w.description LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  if (category) { where.push('w.category_id=?'); params.push(Number(category)); }
  const rows = db.prepare(`
    SELECT w.*, c.name_ar AS category_name, c.icon AS category_icon, u.name AS user_name
    FROM wanted_posts w JOIN categories c ON c.id=w.category_id JOIN users u ON u.id=w.user_id
    WHERE ${where.join(' AND ')} ORDER BY w.id DESC LIMIT 100`).all(...params);
  // Which of my ads already answered which request, so the app can show «عرضت إعلانك ✓» instead of a button that
  // would be refused. Visitors get the same rows without the field.
  if (req.user && rows.length) {
    const mine = db.prepare(`SELECT wanted_id, listing_id FROM wanted_offers WHERE user_id=? AND wanted_id IN (${rows.map(() => '?').join(',')})`)
      .all(req.user.id, ...rows.map((r) => r.id));
    const byPost = new Map();
    for (const o of mine) {
      if (!byPost.has(o.wanted_id)) byPost.set(o.wanted_id, []);
      byPost.get(o.wanted_id).push(o.listing_id);
    }
    for (const r of rows) r.my_offer_listing_ids = byPost.get(r.id) || [];
  }
  res.json({ posts: rows });
});

app.post('/api/wanted', auth, (req, res) => {
  const { title, category_id, max_budget, governorate, description } = req.body || {};
  if (!title || String(title).trim().length < 3 || String(title).trim().length > 120) return res.status(400).json({ error: 'title must be 3-120 characters' });
  if (!category_id || !db.prepare('SELECT 1 FROM categories WHERE id=?').get(Number(category_id))) return res.status(400).json({ error: 'category required' });
  // The budget was written straight from the body with `Number(max_budget) || 0`: no range check, no
  // piastre check, and a fraction of a piastre landed in the pounds column while the trigger rounded its
  // twin. A budget is a money value and takes the same rule as a price.
  if (max_budget !== undefined && max_budget !== null && max_budget !== '') {
    const budget = Number(max_budget);
    if (!Number.isFinite(budget) || budget < 0 || budget > 1e9) return res.status(400).json({ error: 'invalid budget', fields: ['max_budget'] });
    if (!isWholePaisa(budget)) return res.status(400).json({ error: 'invalid budget', fields: ['max_budget'] });
  }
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
  // One ad answers one request once. The row is written before the notification, so a repeat never reaches the
  // person who asked: a second offer of the same ad carries nothing new, and its only effect was another buzz.
  const already = db.prepare('SELECT id FROM wanted_offers WHERE wanted_id=? AND listing_id=?').get(w.id, listing.id);
  if (already) return res.status(409).json({ error: 'already offered' });
  db.prepare('INSERT INTO wanted_offers(wanted_id, listing_id, user_id) VALUES (?,?,?)').run(w.id, listing.id, req.user.id);
  if (w.max_budget > 0 && listing.price > w.max_budget) {
    const n1 = listingNotice(listing, 'عرض على طلبك — فوق الميزانية', `${req.user.name} عرض «${listing.title}» (${egp(listing.price)}) على طلبك «${w.title}»`);
    notify(w.user_id, 'wanted', n1.title, n1.body, `/listing/${listing.id}`);
  } else {
    const n2 = listingNotice(listing, 'حد عرض عليك حاجة طلبتها 🎯', `«${listing.title}» بـ ${egp(listing.price)} من ${req.user.name}`);
    notify(w.user_id, 'wanted', n2.title, n2.body, `/listing/${listing.id}`);
  }
  res.json({ ok: true });
});

// ---------- admin ----------
// Owner analytics: 30-day daily series, marketplace funnel, geography and moderation load. Aggregates only, no personal data.
// ---------- admin audit ----------
// Every admin request is recorded, reads included: who, what, which row, when, from where, and what
// the server answered. Mounted as middleware before the routes so a route added later is covered
// without anyone remembering to log it. Secrets in the body are redacted, never written.
const ADMIN_SCRUB = /pin|password|secret|token|code|otp|authorization/i;
const ADMIN_2FA_REQUIRED = process.env.SOUQ_ADMIN_2FA_REQUIRED === '1';

function scrubAdminBody(body) {
  if (!body || typeof body !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (ADMIN_SCRUB.test(k)) { out[k] = '[redacted]'; continue; }
    out[k] = typeof v === 'string' ? v.slice(0, 120) : v;
  }
  return out;
}

app.use('/api/admin', auth, adminOnly, (req, res, next) => {
  // with the flag on, an admin who has not enrolled can only finish enrolling
  if (ADMIN_2FA_REQUIRED && !/^\/2fa\//.test(req.path)) {
    const row = db.prepare('SELECT totp_enabled_at FROM users WHERE id=?').get(req.user.id);
    if (!row || !row.totp_enabled_at) {
      return res.status(403).json({ error: 'two-factor is required for admin accounts', next: 'POST /api/admin/2fa/setup' });
    }
  }
  const started = Date.now();
  res.on('finish', () => {
    try {
      const route = String(req.originalUrl || req.url || '').split('?')[0];
      const idMatch = /\/api\/admin\/[a-z-]+\/(\d+)/.exec(route);
      const detail = JSON.stringify({ status: res.statusCode, ms: Date.now() - started, ip: req.ip, body: scrubAdminBody(req.body) });
      db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, detail) VALUES (?,?,?,?,?)')
        .run(req.user.id, `${req.method} ${route}`.slice(0, 120), idMatch ? 'admin_route' : null, idMatch ? Number(idMatch[1]) : null, detail.slice(0, 500));
    } catch { }
  });
  next();
});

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
    // Two different questions, two numbers: the offers a moderator could act on are the ones in their listing's
    // current cycle; untracked legacy rows are visible history and cannot be transacted by anyone.
    offers_pending: one(`SELECT COUNT(*) c FROM offers o JOIN listings l ON l.id=o.listing_id
      WHERE o.status IN ('pending','counter_pending') AND l.status='active'
        AND o.sale_cycle IS NOT NULL AND o.sale_cycle = l.sale_cycle`),
    offers_legacy_readonly: one(`SELECT COUNT(*) c FROM offers o JOIN listings l ON l.id=o.listing_id
      WHERE o.status IN ('pending','counter_pending') AND (o.sale_cycle IS NULL OR l.sale_cycle IS NULL OR o.sale_cycle <> l.sale_cycle)`),
    messages: one('SELECT COUNT(*) c FROM messages'),
    users_7d: one("SELECT COUNT(*) c FROM users WHERE created_at >= datetime('now','-7 days')"),
    listings_7d: one("SELECT COUNT(*) c FROM listings WHERE created_at >= datetime('now','-7 days')"),
    // Two different questions, two numbers. A hidden or rejected listing is off the feed but still
    // waiting on a person; a deleted one is gone and nobody is coming back to it. Adding them together
    // made the moderation queue look longer than it is.
    listings_hidden: one("SELECT COUNT(*) c FROM listings WHERE status IN ('hidden','rejected')"),
    listings_deleted: one("SELECT COUNT(*) c FROM listings WHERE status='deleted'"),
    listings_off_feed: one("SELECT COUNT(*) c FROM listings WHERE status IN ('hidden','rejected','deleted')"),
    verified_users: one('SELECT COUNT(*) c FROM users WHERE verified=1'),
    by_category: db.prepare("SELECT c.name_ar, c.slug, COUNT(l.id) n FROM categories c LEFT JOIN listings l ON l.category_id=c.id AND l.status='active' GROUP BY c.id ORDER BY n DESC").all(),
    latest_listings: db.prepare('SELECT * FROM listings ORDER BY id DESC LIMIT 8').all().map(l => listingCard(l)),
  });
});

app.get('/api/admin/reports', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`
    SELECT r.*, u.name AS reporter_name, COALESCE(l.title, r.listing_title) AS listing_title, ru.name AS reported_user_name,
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
  const rep0 = db.prepare('SELECT * FROM reports WHERE id=?').get(req.params.id);
  // P1: a confirmed report can carry a violation; the ladder is applied here, once per confirmation.
  let violation = null;
  if (req.body?.violation === true && rep0) {
    const target = rep0.listing_id ? db.prepare('SELECT user_id, listing_type FROM listings WHERE id=?').get(rep0.listing_id) : null;
    const ownerId = target ? target.user_id : rep0.reported_user_id;
    if (ownerId) violation = recordViolation(ownerId, rep0.listing_id, target && target.listing_type === 'donate' ? 'symbolic_price' : 'report', req.user.id);
  }
  db.prepare("UPDATE reports SET status=?, resolved_at=datetime('now') WHERE id=?").run(status, req.params.id);
  audit(req.user.id, 'report_' + status, 'report', Number(req.params.id));
  const rep = db.prepare('SELECT reporter_id, reason FROM reports WHERE id=?').get(req.params.id);
  if (rep) notify(rep.reporter_id, 'report', status === 'resolved' ? 'بلاغك اتحل ✅' : 'بلاغك اتراجع واتقفل', `بخصوص: ${rep.reason}`, '');
  res.json({ ok: true, status, violation });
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
  // A soft-deleted ad keeps its row so an open report still points at it, and the schema holds the rule
  // "status='deleted' if and only if deleted_at is set". Writing any other status onto it broke that rule
  // and came back as a bare 500. Say what is wrong instead: 404 if there is no such ad, 409 if it is deleted.
  const target = db.prepare('SELECT id, user_id, title, deleted_at FROM listings WHERE id=?').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'not found' });
  if (target.deleted_at) return res.status(409).json({ error: 'listing is deleted' });
  db.prepare('UPDATE listings SET status=? WHERE id=? AND deleted_at IS NULL').run(s, target.id);
  audit(req.user.id, 'listing_' + s, 'listing', target.id);
  const own = target;
  if (own && (s === 'hidden' || s === 'rejected')) {
    notify(own.user_id, 'moderation', s === 'hidden' ? 'إعلانك اتخفى للمراجعة' : 'إعلانك اترفض', `«${own.title}» — راجع قواعد النشر ونصايح الأمان`, '/my/listings');
  }
  res.json({ ok: true });
});

app.post('/api/admin/listings/bulk-status', auth, adminOnly, (req, res) => {
  const { ids, status } = req.body || {};
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(Number.isInteger)) return res.status(400).json({ error: 'bad ids' });
  if (!['active', 'hidden', 'rejected'].includes(status)) return res.status(400).json({ error: 'bad status' });
  const up = db.prepare('UPDATE listings SET status=? WHERE id=? AND deleted_at IS NULL');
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

// Owner view of the code channel: what it cost today, how close it is to the cap, and what broke.
app.get('/api/admin/messaging', auth, adminOnly, (req, res) => {
  res.json({
    preferred: messenger.preferred,
    whatsapp_configured: messenger.whatsappConfigured(),
    sms_configured: smsConfigured(),
    wallet: messenger.wallet.snapshot(),
    alerts: messenger.wallet.alerts(),
    last_send: lastCodeSend,
  });
});

// The price-type review queue: every listing that switched between a real price and a symbolic one
// and is still waiting, with who asked and which way it was going.
app.get('/api/admin/type-changes', auth, adminOnly, (req, res) => {
  const rows = db.prepare(`SELECT a.id AS change_id, a.target_id AS listing_id, a.detail, a.created_at,
      l.title, l.price, l.listing_type, l.status, l.user_id
    FROM audit_log a JOIN listings l ON l.id = a.target_id
    WHERE a.action='listing_type_change' AND l.status='pending' AND l.deleted_at IS NULL
    ORDER BY a.id DESC LIMIT 100`).all();
  res.json({
    count: rows.length,
    changes: rows.map((r) => {
      let d = {};
      try { d = JSON.parse(r.detail || '{}'); } catch { }
      const seller = r.user_id ? db.prepare('SELECT id, name, phone FROM users WHERE id=?').get(r.user_id) : null;
      return { ...r, detail: undefined, from: d.from || null, to: d.to || null, seller };
    }),
  });
});

app.post('/api/admin/listings/:id/type-decision', auth, adminOnly, (req, res) => {
  const l = db.prepare('SELECT * FROM listings WHERE id=? AND deleted_at IS NULL').get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not found' });
  if (l.status !== 'pending') return res.status(409).json({ error: 'this listing is not waiting for a decision' });
  const approve = req.body?.approve === true;
  if (!approve) {
    // refusing the switch puts the listing back the way it was: same type, visible again
    const row = db.prepare("SELECT detail FROM audit_log WHERE action='listing_type_change' AND target_id=? ORDER BY id DESC LIMIT 1").get(l.id);
    let d = {};
    try { d = JSON.parse(row?.detail || '{}'); } catch { }
    if (d.from) db.prepare('UPDATE listings SET listing_type=? WHERE id=?').run(d.from, l.id);
    db.prepare("UPDATE listings SET status='active' WHERE id=?").run(l.id);
    db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, detail) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'listing_type_decision', 'listing', l.id, JSON.stringify({ approve: false, restored: d.from || null }));
    return res.json({ ok: true, approved: false, listing_type: d.from || l.listing_type, status: 'active' });
  }
  db.prepare("UPDATE listings SET status='active' WHERE id=?").run(l.id);
  db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, detail) VALUES (?,?,?,?,?)')
    .run(req.user.id, 'listing_type_decision', 'listing', l.id, JSON.stringify({ approve: true, listing_type: l.listing_type }));
  res.json({ ok: true, approved: true, listing_type: l.listing_type, status: 'active' });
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
  // An empty export used to be a 2-byte file (just the BOM). Say it in words instead.
  if (!rows.length) {
    audit(req.user.id, 'export_' + req.params.what, 'export', 0, '0 rows');
    const empty = req.params.what === 'reports' ? 'مفيش بلاغات' : 'مفيش بيانات';
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="souq-${req.params.what}.csv"`);
    return res.send('\ufeff' + empty + '\r\n');
  }
  const head = Object.keys(rows[0]);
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
  const { store_name, announcement, featured_price, donate_min_age_days } = req.body || {};
  if ((store_name !== undefined && (typeof store_name !== 'string' || store_name.length > 80)) || (announcement !== undefined && (typeof announcement !== 'string' || announcement.length > 300)) ||
      (featured_price !== undefined && !(Number.isFinite(Number(featured_price)) && Number(featured_price) >= 0 && Number(featured_price) <= 100000)) ||
      (donate_min_age_days !== undefined && !(Number.isFinite(Number(donate_min_age_days)) && Number(donate_min_age_days) >= 0 && Number(donate_min_age_days) <= 365)))
    return res.status(400).json({ error: 'invalid settings' });
  if (store_name !== undefined) setSetting('store_name', store_name);
  if (announcement !== undefined) setSetting('announcement', announcement);
  if (featured_price !== undefined) setSetting('featured_price', featured_price);
  if (donate_min_age_days !== undefined) setSetting('donate_min_age_days', donate_min_age_days);
  res.json({ ok: true });
});

// ---------- WhatsApp Cloud API webhook ----------
// Meta verifies the endpoint with a GET handshake, then reports what happened to every message with a
// signed POST. The signature is checked over the raw body before anything reads the payload, because
// a forged "delivered" would silence the SMS fallback for a code that never arrived.
const WA_VERIFY_TOKEN = process.env.SOUQ_WA_VERIFY_TOKEN || '';
const WA_APP_SECRET = process.env.SOUQ_WA_APP_SECRET || '';

app.get('/api/whatsapp/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = req.query['hub.challenge'];
  if (mode !== 'subscribe') return res.status(400).json({ error: 'bad mode' });
  if (!WA_VERIFY_TOKEN || token !== WA_VERIFY_TOKEN) return res.status(403).json({ error: 'bad verify token' });
  res.type('text/plain').send(String(challenge || ''));
});

app.post('/api/whatsapp/webhook', (req, res) => {
  if (!WA_APP_SECRET) return res.status(503).json({ error: 'webhook secret not configured' });
  const sig = String(req.get('x-hub-signature-256') || '');
  const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const expected = 'sha256=' + crypto.createHmac('sha256', WA_APP_SECRET).update(raw).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return res.status(403).json({ error: 'bad signature' });
  }
  let handled = 0;
  for (const entry of (req.body && req.body.entry) || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const st of value.statuses || []) {
        const id = String(st.id || '');
        if (!id) continue;
        const status = String(st.status || 'unknown');
        const errCode = st.errors && st.errors[0] ? Number(st.errors[0].code) || null : null;
        const at = Date.now();
        db.prepare(`INSERT INTO wa_messages(message_id, phone, status, error_code, created_at, status_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(message_id) DO UPDATE SET status=excluded.status, error_code=excluded.error_code, status_at=excluded.status_at`)
          .run(id, String(st.recipient_id || ''), status, errCode, at, at);
        if (status === 'delivered' || status === 'read') messenger.confirmDelivery(id);
        handled += 1;
      }
    }
  }
  res.json({ ok: true, handled });
});

// ---------- Paymob webhook ----------
// Paymob reports a transaction with a signed POST and puts the signature in the query string. The
// signature covers 20 fields of body.obj in a fixed order, so it is checked before anything is read out
// of the object; a forged "success" then never reaches the database. What the request does is decided in
// payments/settle.js, which compares the amount to the stored intention and refuses a second delivery of
// the same transaction - the two things that were missing before this route existed.
//
// 503 when the provider is not configured: this route moves money and must not be open by default.
app.post('/api/paymob/webhook', (req, res) => {
  const cfg = paymobConfig();
  if (!cfg.ok || !cfg.hmacSecret) return res.status(503).json({ error: 'payment provider not configured' });
  const hmac = String(req.query.hmac || req.get('x-paymob-hmac') || '');
  const obj = req.body && req.body.obj;
  if (!obj) return res.status(400).json({ error: 'no transaction object' });
  let out;
  try {
    out = settleTransaction(db, { hmacSecret: cfg.hmacSecret, receivedHmac: hmac, obj });
  } catch (e) {
    // A settlement that throws has to be visible and retryable: the provider will redeliver, and the
    // transaction id means the retry is safe.
    console.error('paymob webhook failed:', e && e.message);
    return res.status(500).json({ error: 'settlement failed' });
  }
  // The provider only needs the status code, but the body names the verdict so an operator reading logs
  // can tell a settlement from a refusal without opening the database.
  res.status(out.http).json({ verdict: out.verdict });
});

// ---------- static ----------
// private chat media: only the file's owner and the people they actually sent it to may fetch it.
//
// The rule used to be "some message mentions this path and I am in that conversation", which made
// knowing a filename into a permission: anyone could write somebody else's path into a message and
// read the file, and whoever wrote it first could lock the real owner out (the lookup took LIMIT 1
// with no ORDER BY). Authorization now comes from the media row that the upload wrote, and a
// message only counts as a reference when its sender is the file's owner.
//   - the owner always opens their own file, even before it is sent anywhere
//   - a recipient opens it once the owner's message references it in a conversation they are in
//   - a file with no owner recorded (a row backfilled as legacy, or no row at all) keeps the old
//     rule, because there is no owner to check against and those files predate the inventory
app.get('/chat-media/:name', auth, (req, res) => {
  const name = String(req.params.name || '');
  if (!/^img-[a-z0-9-]+\.(png|jpe?g|webp|gif)$/.test(name)) return res.status(404).json({ error: 'not found' });
  // who may read it is decided in media.canReadMedia, including the admin exception and its audit
  // row. This route authorizes nothing itself: one rule, one place, so the two cannot disagree.
  const access = canReadMedia(req.user, '/chat-media/' + name);
  if (!access.allowed) return res.status(access.known ? 403 : 404).json({ error: access.known ? 'forbidden' : 'not found' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  // A row can outlive its file: deleted from disk, moved by a restore, or never copied to this host.
  // The callback is the only thing standing between that and express's default error page, which
  // carries the absolute path. So the error is answered here as plain JSON, with no path in it.
  res.sendFile(path.join(CHAT_MEDIA_DIR, name), (err) => {
    if (!err) return;
    if (res.headersSent) return res.destroy();   // mid-stream: nothing truthful left to say
    res.status(404).json({ error: 'not found' });
  });
});

// ---------- mobile API ----------
// Last-read pointer per participant: the app sends the id it has seen, the other side learns it
// live so "seen" ticks work without polling.
app.post('/api/conversations/:id/read', auth, (req, res) => {
  const c = getConvForUser(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  const maxId = Number(db.prepare('SELECT MAX(id) m FROM messages WHERE conversation_id=?').get(c.id).m) || 0;
  const asked = Number(req.body?.last_message_id) || maxId;
  const upto = Math.max(0, Math.min(asked, maxId));
  db.prepare("UPDATE messages SET read_at=datetime('now') WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL AND id<=?").run(c.id, req.user.id, upto);
  const col = c.buyer_id === req.user.id ? 'buyer_last_read_id' : 'seller_last_read_id';
  db.prepare(`UPDATE conversations SET ${col}=MAX(COALESCE(${col},0),?) WHERE id=?`).run(upto, c.id);
  const other = c.buyer_id === req.user.id ? c.seller_id : c.buyer_id;
  publish(other, 'read', { conversation_id: c.id, user_id: req.user.id, last_message_id: upto });
  res.json({ ok: true, last_message_id: upto });
});

// Live channel (Server-Sent Events). EventSource cannot send headers, so the same bearer token
// comes as ?token=. Each event carries an id; a reconnect with Last-Event-ID replays what was missed.
app.get('/api/events', (req, res) => {
  const token = String(req.query.token || '');
  const row = token ? db.prepare("SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at > datetime('now','-30 days')").get(hashToken(token)) : null;
  if (!row) return res.status(401).json({ error: 'unauthorized' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const lastId = req.headers['last-event-id'] || req.query.since;
  if (lastId) for (const ev of replay(row.id, lastId)) res.write(frameOf(ev));
  res.write(`event: ready\ndata: ${JSON.stringify({ user_id: row.id, clients: clientCount(row.id) + 1 })}\n\n`);
  addClient(row.id, res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  req.on('close', () => { clearInterval(ping); removeClient(row.id, res); });
});

// Devices: one row per install. The token is never returned, only its last 6 characters.
const DEVICE_PLATFORMS = new Set(['ios', 'android', 'web']);
app.post('/api/devices', auth, (req, res) => {
  const platform = String(req.body?.platform || '').toLowerCase();
  const token = String(req.body?.token || '');
  if (!DEVICE_PLATFORMS.has(platform)) return res.status(400).json({ error: 'platform must be ios, android or web' });
  if (token.length < 16 || token.length > 4096) return res.status(400).json({ error: 'invalid device token' });
  const appVersion = String(req.body?.app_version || '').slice(0, 32);
  const locale = String(req.body?.locale || '').slice(0, 16);
  db.prepare(`INSERT INTO devices(user_id, platform, token, app_version, locale) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id, token) DO UPDATE SET platform=excluded.platform, app_version=excluded.app_version,
      locale=excluded.locale, last_seen_at=datetime('now'), revoked_at=NULL`).run(req.user.id, platform, token, appVersion, locale);
  const d = db.prepare('SELECT id FROM devices WHERE user_id=? AND token=?').get(req.user.id, token);
  res.status(201).json({ id: d.id, platform });
});
app.get('/api/devices', auth, (req, res) => {
  const rows = db.prepare('SELECT id, platform, token, app_version, locale, created_at, last_seen_at FROM devices WHERE user_id=? AND revoked_at IS NULL ORDER BY id DESC').all(req.user.id);
  res.json({ devices: rows.map((d) => ({ ...d, token: '…' + d.token.slice(-6) })) });
});
app.delete('/api/devices/:id', auth, (req, res) => {
  const info = db.prepare("UPDATE devices SET revoked_at=datetime('now') WHERE id=? AND user_id=? AND revoked_at IS NULL").run(Number(req.params.id) || 0, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

// What the app needs to know about this server before it shows a "verify your phone" screen.
// A healthcheck that needs the database is not a healthcheck: if it queries, a slow query or a locked file
// makes a healthy process look dead and a supervisor restarts it in a loop. No auth, no db, no disk.
app.get('/api/health', (req, res) => res.json({ ok: true, uptime: Math.round(process.uptime()) }));

app.get('/api/mobile/status', auth, (req, res) => {
  res.json({
    api_version: 1, live_channel: 'sse', live_channel_url: '/api/events',
    sms_configured: smsConfigured(), push_configured: pushConfigured(),
    otp_channel: messenger.preferred, whatsapp_configured: messenger.whatsappConfigured(),
    uploads: { endpoint: '/api/uploads', method: 'POST', content_type: 'multipart/form-data', field: 'file', max_bytes: UPLOAD_MAX_BYTES, max_request_bytes: MAX_UPLOAD_TOTAL_BYTES, max_files: 2, formats: ['png', 'jpeg', 'webp', 'gif'] },
    devices: (req.user ? db.prepare('SELECT COUNT(*) c FROM devices WHERE user_id=? AND revoked_at IS NULL').get(req.user.id).c : 0),
  });
});

// Multipart image upload for the mobile clients: the phone posts bytes, the server validates the
// magic bytes, strips EXIF by re-encoding to webp, and answers with a URL. The old base64 path
// (POST body {image: dataUrl}) still works for the web client.
function readMultipart(req, { maxBytes = UPLOAD_MAX_BYTES, maxFiles = 2 } = {}) {
  return new Promise((resolve, reject) => {
    let bb;
    try { bb = busboy({ headers: req.headers, limits: { fileSize: maxBytes, files: maxFiles, fields: 8, parts: 12 } }); }
    catch { return reject(new Error('not multipart')); }
    const files = []; let tooBig = false; let tooTotal = false; let total = 0; let tooMany = false;
    bb.on('file', (field, stream, info) => {
      const chunks = []; let size = 0;
      stream.on('data', (d) => {
        size += d.length; total += d.length;
        // the per-request ceiling is enforced while the body arrives, not after it is all in memory:
        // checking afterwards meant a 24MB request was fully buffered before being refused.
        if (total > MAX_UPLOAD_TOTAL_BYTES) { tooTotal = true; return; }
        if (size <= maxBytes) chunks.push(d);
      });
      stream.on('limit', () => { tooBig = true; });
      stream.on('end', () => { if (chunks.length) files.push({ field, filename: info.filename, mimeType: info.mimeType, buf: Buffer.concat(chunks) }); });
    });
    // busboy stops at the file limit and says nothing: the fifth file vanished while the response said
    // 201, so the seller believed it uploaded. This turns that into a refusal the client can show.
    bb.on('filesLimit', () => { tooMany = true; });
    bb.on('partsLimit', () => { tooMany = true; }); // a ninth field silently dropped the fourth file
    bb.on('error', reject);
    bb.on('close', () => resolve({ files, tooBig, tooTotal, tooMany }));
    req.pipe(bb);
  });
}
// The listings and chat doors convert images too, so they hit the same queue as /api/uploads. Before
// this, a full queue threw UPLOAD_BUSY out of sanitizeImageList, the error middleware turned it into a
// bare 500, and the seller was told "server error" with no way to know whether to retry.
const queueFull = (res) => {
  res.set('Retry-After', '30');
  return res.status(503).json({ error: 'queue_full', retry_after: 30, message: 'السيرفر مشغول في تحويل الصور دلوقتي. جرّب تاني بعد ٣٠ ثانية.' });
};

// In-flight uploads, checked before a single byte of the body is read. A check after readMultipart would
// let 48 concurrent requests swallow their 10MB each before any of them got a 503, and then the cap would
// be decoration. 16 in flight (2 converting, 14 queued) is the number the memory budget in the README is
// built on.
const UPLOAD_MAX_IN_FLIGHT = 16;
let uploadsInFlight = 0;
const uploadGate = (req, res, next) => {
  if (uploadsInFlight >= UPLOAD_MAX_IN_FLIGHT) {
    res.set('Retry-After', '30');
    // Answer first, then close the socket. Without the destroy the client keeps sending its 10MB into a
    // connection nobody is reading, and the memory the gate was meant to save is spent on the body of a
    // request that was already refused.
    res.on('finish', () => { try { req.destroy(); } catch { /* already gone */ } });
    res.status(503).json({ error: 'queue_full', retry_after: 30, message: 'السيرفر مشغول في تحويل الصور دلوقتي. جرّب تاني بعد ٣٠ ثانية.' });
    return;
  }
  uploadsInFlight++;
  let done = false;
  const release = () => { if (!done) { done = true; uploadsInFlight--; } };
  res.on('finish', release); res.on('close', release);
  next();
};

app.post('/api/uploads', auth, uploadGate, async (req, res) => {
  if (!/^multipart\/form-data/i.test(String(req.headers['content-type'] || ''))) return res.status(415).json({ error: 'multipart/form-data required' });
  if (!RL_OFF && !uploadRateOk(req.user.id)) return res.status(429).json({ error: 'rate limited', retry: '10 دقايق (رفع صور)' });
  let parsed;
  try { parsed = await readMultipart(req); } catch { return res.status(400).json({ error: 'invalid multipart body' }); }
  if (parsed.tooTotal) return res.status(413).json({ error: 'request too large', max_total_bytes: MAX_UPLOAD_TOTAL_BYTES, max_bytes: UPLOAD_MAX_BYTES });
  if (parsed.tooBig) return res.status(413).json({ error: 'file too large', max_bytes: UPLOAD_MAX_BYTES });
  if (parsed.tooMany) return res.status(400).json({ error: 'too many files', max_files: 2, message: 'أقصى عدد صور في الطلب الواحد صورتين. ارفعهم واحدة واحدة.' });
  // The per-file cap is 10MB and there are up to four files, so one request could otherwise hand the box
  // 40MB of buffers to decode at once. Twenty covers a listing's four phone photos.
  const totalBytes = parsed.files.reduce((s2, f) => s2 + f.buf.length, 0);
  if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) return res.status(413).json({ error: 'request too large', max_total_bytes: MAX_UPLOAD_TOTAL_BYTES, max_bytes: UPLOAD_MAX_BYTES });
  if (!parsed.files.length) return res.status(400).json({ error: 'no file field' });
  const kind = req.query.kind === 'chat' ? 'chat' : 'listing';
  // the inventory records what an upload is for. An avatar lives in the same folder as a listing
  // image, so the only difference is the label: `?kind=avatar` keeps the row honest.
  const mediaKind = req.query.kind === 'chat' ? 'chat' : req.query.kind === 'avatar' ? 'avatar' : 'listing';
  const dir = kind === 'chat' ? CHAT_MEDIA_DIR : UPLOADS_DIR;
  const prefix = kind === 'chat' ? '/chat-media/' : '/uploads/';
  const batch = parsed.files.slice(0, 2); // two files at the per-file cap is exactly the 20MB ceiling
  // the incoming bytes are an upper bound: the saved file is re-encoded and usually smaller, so the
  // quota can refuse a hair early but never lets an account past the cap
  if (overQuota(req.user.id, batch.reduce((s, f) => s + f.buf.length, 0))) return res.status(413).json(quotaBody(req.user.id));
  // Validate and encode the WHOLE batch before anything is written. The old loop wrote file 1 and then
  // refused file 2, so `[jpeg, heic]` left a file and a media row the client never got a URL for, while
  // `[heic, jpeg]` left nothing. The quota is SUM(bytes) with no DELETE, so that orphan ate the seller's
  // quota permanently. Now every rejection is pre-side-effect, whatever order the files arrive in.
  const encoded = [];
  for (const f of batch) {
    // A HEIC photo is not a broken upload, it is the iPhone default. Name it so the client can tell the
    // seller what to do (switch the camera to "Most Compatible", or upload from the browser) instead of
    // showing "invalid image" to someone whose photo is perfectly fine.
    if (isHeifContainer(f.buf)) return res.status(415).json({
      error: 'heic_not_supported', accepts: ['png', 'jpeg', 'webp', 'gif'], max_bytes: UPLOAD_MAX_BYTES,
      message: 'الصورة بصيغة HEIC (صيغة آيفون الافتراضية). غيّر إعداد الكاميرا لـ «Most Compatible»، أو ارفع الصورة من المتصفح.',
    });
    let enc;
    try { enc = await encodeImageBuffer(f.buf); }
    catch (e) { if (isBusyError(e)) { res.set('Retry-After', '30'); return res.status(503).json({ error: 'queue_full', retry_after: 30 }); } throw e; }
    if (!enc) return res.status(400).json({ error: 'invalid image', accepts: ['png', 'jpeg', 'webp', 'gif'], max_bytes: UPLOAD_MAX_BYTES });
    encoded.push(enc);
  }
  const out = [];
  for (const enc of encoded) {
    const saved = writeEncodedImage(enc, dir);
    recordMedia({ userId: req.user.id, kind: mediaKind, key: prefix + saved.name, bytes: saved.bytes, checksum: fileChecksum(dir, saved.name) });
    out.push({ url: prefix + saved.name, width: saved.width, height: saved.height, bytes: saved.bytes, content_type: saved.contentType });
  }
  res.status(201).json({ kind, files: out });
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

// push needs the device list but must not import the database; index.js hands it over here
setDeviceResolver((userId) => db.prepare('SELECT token FROM devices WHERE user_id=? AND revoked_at IS NULL').all(userId));
// ---------- refresh tokens: one sign-in per device, and no token that never expires ----------
// Why this exists: a 30-day session means ~12 verification codes per device per year, which is the
// biggest running cost in the plan (docs/AUTH-REFRESH.md). A long-lived refresh token removes the
// repeat codes, but a token with no expiry can never be stopped once it leaks, so every token here
// has expires_at, rotates on every use (each rotation restarts the full year, which is the
// sliding window the user asked for), and a reused token kills its whole family.
// refresh_tokens and its indexes now live in db.js, next to the rest of the schema.

const ACCESS_TTL_MIN = Number(process.env.SOUQ_ACCESS_TTL_MIN || 60);       // 15 minutes – 1 hour
const REFRESH_TTL_DAYS = Number(process.env.SOUQ_REFRESH_TTL_DAYS || 365);   // one year, sliding on every use

function newRefreshToken(userId, family, deviceId) {
  const raw = crypto.randomBytes(32).toString('hex');
  const id = 'rt_' + crypto.randomBytes(9).toString('hex');
  const now = Date.now();
  db.prepare(`INSERT INTO refresh_tokens(id,user_id,family,device_id,token_hash,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?)`).run(id, userId, family, deviceId ? String(deviceId).slice(0, 64) : null, hashToken(raw), now, now + REFRESH_TTL_DAYS * 86400000);
  return { id, token: raw };
}

function newAccessToken(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id) VALUES (?,?)').run(hashToken(token), userId);
  return token;
}

// A function declaration so the sign-in routes above can call it; the table is created at startup,
// before the server accepts a request.
function issueSession(userId, deviceId) {
  const family = 'fam_' + crypto.randomBytes(9).toString('hex');
  const rt = newRefreshToken(userId, family, deviceId);
  return {
    token: newAccessToken(userId),
    refresh_token: rt.token,
    token_type: 'Bearer',
    access_expires_in: ACCESS_TTL_MIN * 60,
    refresh_expires_in: REFRESH_TTL_DAYS * 86400,
  };
}

// Rotate: every refresh returns a new pair and burns the old token. Presenting a token that was
// already rotated counts as theft: the whole family is revoked and every session is dropped.
app.post('/api/auth/refresh', (req, res) => {
  const raw = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
  if (!raw) return res.status(400).json({ error: 'refresh_token is required' });
  const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash=?').get(hashToken(raw));
  if (!row) return res.status(401).json({ error: 'invalid_refresh_token' });
  if (row.revoked_at) return res.status(401).json({ error: 'refresh_revoked' });
  if (row.rotated_at) {
    const now = Date.now();
    db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE family=? AND revoked_at IS NULL').run(now, row.family);
    db.prepare('UPDATE refresh_tokens SET reused_at=? WHERE id=?').run(now, row.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.user_id);
    return res.status(401).json({ error: 'refresh_reused', note: 'الرمز ده اتستخدم قبل كده، فكل الجلسات اتقفلت. سجّل دخول تاني.' });
  }
  if (row.expires_at < Date.now()) return res.status(401).json({ error: 'refresh_expired' });
  const next = newRefreshToken(row.user_id, row.family, row.device_id);
  db.prepare('UPDATE refresh_tokens SET rotated_at=?, replaced_by=? WHERE id=?').run(Date.now(), next.id, row.id);
  res.json({
    token: newAccessToken(row.user_id), refresh_token: next.token, token_type: 'Bearer',
    access_expires_in: ACCESS_TTL_MIN * 60, refresh_expires_in: REFRESH_TTL_DAYS * 86400,
  });
});

// Sign out everywhere: every refresh token and every session for the account.
app.post('/api/auth/logout-all', auth, (req, res) => {
  const now = Date.now();
  const tokens = db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now, req.user.id).changes;
  const sessions = db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.user.id).changes;
  res.json({ ok: true, revoked_tokens: tokens, ended_sessions: sessions });
});

// The device list, so one device can be cancelled without touching the others.
app.get('/api/auth/devices', auth, (req, res) => {
  const rows = db.prepare(`SELECT device_id, MAX(created_at) AS last_seen, COUNT(*) AS tokens
    FROM refresh_tokens WHERE user_id=? AND revoked_at IS NULL GROUP BY device_id ORDER BY last_seen DESC`).all(req.user.id);
  res.json({ devices: rows.map((r) => ({ device_id: r.device_id || 'unknown', last_seen: new Date(r.last_seen).toISOString(), tokens: r.tokens })) });
});

app.delete('/api/auth/devices/:device', auth, (req, res) => {
  const n = db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE user_id=? AND device_id=? AND revoked_at IS NULL')
    .run(Date.now(), req.user.id, String(req.params.device)).changes;
  if (!n) return res.status(404).json({ error: 'device not found' });
  res.json({ ok: true, revoked_tokens: n });
});

// ---------- the end of the API surface ----------
// Everything under /api answers JSON, including the paths that do not exist: an HTML 404 page from
// the framework's default handler tells an API client nothing and leaks nothing useful either.
app.use('/api', (req, res) => res.status(404).json({ error: 'not found', code: 'not_found' }));
// A missing upload is a 404, not the single-page app's index.html (which used to answer 200).
app.use('/uploads', (req, res) => res.status(404).json({ error: 'not found', code: 'not_found' }));
// Last resort: an unexpected throw answers JSON with no stack and no disk path. Before this, an
// exception anywhere returned Express's HTML error page with the absolute server path in it.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // A client error keeps its own status: a malformed JSON body is a 400 and an oversized body is a
  // 413, and swallowing either into a 500 would tell the client to retry something it must fix.
  const status = Number(err && (err.status || err.statusCode)) || 500;
  if (status < 500) return res.status(status).json({ error: 'bad request', code: 'bad_request' });
  console.error('unhandled', req.method, req.originalUrl, err && err.message);
  res.status(500).json({ error: 'server error', code: 'internal' });
});

// Bind to loopback unless the operator says otherwise: an accidental 0.0.0.0 bind puts the site on every interface the box has,
// which is how a dev machine ends up serving the internet. SOUQ_HOST=0.0.0.0 is the explicit opt-in for a real deployment.
const HOST = String(process.env.SOUQ_HOST || '127.0.0.1').trim();
const server = app.listen(PORT, HOST, () => console.log(`Souq Mostamal running on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
// slow-client (slowloris) limits: a client has 15 s to send headers and 60 s to finish a request
server.headersTimeout = 15000; server.requestTimeout = 60000; server.keepAliveTimeout = 5000; server.maxHeadersCount = 60;

// Graceful shutdown: stop accepting connections, let in-flight requests finish, close the database.
// Needed for a clean restart during a deploy, and so a test run that stops the server lets the
// process exit normally instead of being killed (killed processes skip exit handlers, which is
// exactly what a coverage or profiler run needs to flush).
const shutdown = () => {
  server.close(() => { try { db.close(); } catch { /* already closed */ } process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

