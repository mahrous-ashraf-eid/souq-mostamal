// Soft delete: a deleted listing or account must not come back from any read path.
//
// Two halves:
//   1) a static inventory of every route that touches listings. Each one must be classified -
//      filtered by `status='active'` (a soft delete hides the row, so the filter already excludes it),
//      or listed below with a reason. A new route that nobody classified fails the test.
//   2) live checks against a real server: publish, delete, then ask every public read route again.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { softDeleteListing, softDeleteUser } from '../server/retention.js';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

// ---- 1) static inventory ---------------------------------------------------
const src = fs.readFileSync(path.join(process.cwd(), 'server/index.js'), 'utf8');
const routeRe = /app\.(get|post|put|patch|delete)\(\s*'([^']+)'/g;
const starts = [];
let m;
while ((m = routeRe.exec(src))) starts.push({ method: m[1], route: `${m[1].toUpperCase()} ${m[2]}`, i: m.index });

// Routes that touch listings and are not filtered by status='active'. Each needs a reason.
const EXCEPTIONS = {
  'GET /api/me/export': 'own data export; includes the rows the account owns, deleted ones included on purpose',
  'POST /api/listings': 'write',
  'PUT /api/listings/:id': 'write',
  'DELETE /api/listings/:id': 'write',
  'POST /api/listings/:id/duplicate': 'write',
  'POST /api/listings/:id/sold': 'write',
  'POST /api/listings/:id/feature': 'write',
  'POST /api/listings/:id/favorite': 'write',
  'POST /api/listings/:id/chat': 'write',
  'POST /api/listings/:id/offers': 'write',
  'POST /api/listings/:id/rent-requests': 'write',
  'POST /api/rent-requests/:id/respond': 'write',
  'POST /api/rent-requests/:id/cancel': 'write',
  'POST /api/offers/:id/respond': 'write',
  'POST /api/offers/:id/confirm': 'write',
  'POST /api/wanted/:id/offer': 'write',
  'POST /api/admin/listings/:id/status': 'admin write',
  'POST /api/admin/reports/:id/resolve': 'admin write',
  'GET /api/rent-requests': 'rental records already agreed between two people; the row is a contract, not a listing card',
  'GET /api/my/favorites': 'reads the buyer\'s own favourites, filtered with deleted_at IS NULL',
  'GET /api/my/listings': 'reads the seller\'s own listings, filtered with deleted_at IS NULL',
  'GET /api/my/stats': 'counts for the seller\'s own dashboard; deleted rows are counted out in the query',
  'GET /api/my/offers': 'the buyer\'s own offers; an offer is a record of a conversation, not a listing card',
  'GET /api/conversations': 'the thread list; the other side keeps the conversation, the deleted side is anonymised',
  'GET /api/conversations/:id/messages': 'the thread itself; kept for the other side by policy',
  'GET /api/admin/listings': 'admin list: must see deleted rows, that is how they are restored or purged',
  'GET /api/admin/reports': 'admin moderation queue, keeps deleted rows as the record',
  'GET /api/admin/flagged-messages': 'admin moderation queue',
  'GET /api/admin/export/:what.csv': 'admin export for moderation records',
  'GET /api/admin/type-changes': 'admin queue of listings waiting for a price-type decision; only status=pending rows, and deleted ones are filtered out',
  'POST /api/admin/listings/:id/type-decision': 'admin write on one pending listing; deleted rows are filtered out of the lookup',
};

const unclassified = [];
let withStatusFilter = 0;
for (let k = 0; k < starts.length; k++) {
  const body = src.slice(starts[k].i, k + 1 < starts.length ? starts[k + 1].i : src.length);
  if (!/FROM listings|JOIN listings/.test(body)) continue;
  const filtered = /status\s*=\s*'active'|status IN \(/.test(body);
  if (filtered) { withStatusFilter++; continue; }
  if (!EXCEPTIONS[starts[k].route]) unclassified.push(starts[k].route);
}
ok('every listing route is classified (status filter, or a documented exception)', unclassified.length === 0, unclassified.join(', '));
ok('the public reads really are status-filtered', withStatusFilter >= 15, String(withStatusFilter));

// ---- 2) live checks --------------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-softdel-'));
const dbPath = path.join(dir, 'souq.db');
const port = await freePort();  // the OS picks a free port; a random range collided
const env = { ...process.env, PORT: String(port), SOUQ_DB: dbPath, SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000', SOUQ_DEMO_CODES: '1' };
const child = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;
const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
const waitUp = async () => {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${base}/api/meta`); if (r.ok) return true; } catch { }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

try {
  const up = await waitUp();
  ok('server started', up);
  if (up) {
    const db = new Database(dbPath);
    db.pragma('busy_timeout = 5000');
    const reg = async (name, phone) => (await call('/api/auth/register', 'POST', { name, phone, pin: '482916' , code: await codeFor(phone) })).j;
    const seller = await reg('بائع الحذف', '01299990001');
    const buyer = await reg('مشتري الحذف', '01299990002');
    const cat = (await call('/api/meta')).j.categories[0].id;
    const title = 'إعلان-للحذف-٩٩٩';
    const created = await call('/api/listings', 'POST', { title, price: 1234, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
    const id = created.j.id;
    ok('listing created', !!id, JSON.stringify(created.j));

    const feed = async () => (await call('/api/listings?limit=50')).j.listings || [];
    const search = async () => (await call(`/api/listings?q=${encodeURIComponent(title)}&limit=50`)).j.listings || [];

    // visible before
    ok('before: in the feed', (await feed()).some((l) => l.id === id));
    ok('before: in search', (await search()).some((l) => l.id === id));
    ok('before: the detail page opens', (await call(`/api/listings/${id}`)).s === 200);
    await call(`/api/listings/${id}/favorite`, 'POST', null, buyer.token);
    ok('before: in the buyer\'s favourites', ((await call('/api/my/favorites', 'GET', null, buyer.token)).j.listings || []).some((l) => l.id === id));

    // delete it, then ask the same questions
    const del = softDeleteListing(db, id);
    ok('soft delete reported success', del.ok === true, JSON.stringify(del));

    ok('after: gone from the feed', !(await feed()).some((l) => l.id === id));
    ok('after: gone from search', !(await search()).some((l) => l.id === id));
    ok('after: the detail page is 404 for a stranger', (await call(`/api/listings/${id}`)).s === 404);
    ok('after: the detail page is 404 for the owner', (await call(`/api/listings/${id}`, 'GET', null, seller.token)).s === 404);
    ok('after: gone from the buyer\'s favourites', !((await call('/api/my/favorites', 'GET', null, buyer.token)).j.listings || []).some((l) => l.id === id));
    ok('after: gone from the seller\'s own list', !((await call('/api/my/listings', 'GET', null, seller.token)).j.listings || []).some((l) => l.id === id));

    // now the account
    const second = await call('/api/listings', 'POST', { title: title + '-حساب', price: 999, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
    const sid = second.j.id;
    const sellerId = seller.user ? seller.user.id : seller.id;
    const d2 = softDeleteUser(db, sellerId);
    ok('account soft delete reported success', d2.ok === true, JSON.stringify(d2));
    ok('after: the account\'s listing left the feed', !(await feed()).some((l) => l.id === sid));
    ok('after: the account\'s listing page is 404', (await call(`/api/listings/${sid}`)).s === 404);
    ok('after: the account cannot use its old session', (await call('/api/me', 'GET', null, seller.token)).s === 401);
    const row = db.prepare('SELECT name, phone FROM users WHERE id=?').get(sellerId);
    ok('after: the account is anonymised', row.name === 'مستخدم محذوف' && row.phone.startsWith('deleted:'), JSON.stringify(row));
    db.close();
  }
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
