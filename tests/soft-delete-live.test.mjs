// Soft delete, proven by live HTTP calls instead of by reading the source.
//
// The inventory in soft-delete.test.mjs proves that a route's SQL mentions status='active'. That is
// a reading of the code, not a test of the behaviour: a route can filter in one place and leak in
// another. This file publishes a listing, makes it visible on every surface, soft-deletes it, and
// asks every one of those routes again over HTTP.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { softDeleteListing } from '../server/retention.js';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-softlive-'));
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
const codeFor = async (phone) => (await call('/api/auth/otp/start', 'POST', { phone })).j?.demo_code;
const waitUp = async () => {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`${base}/api/meta`); if (r.ok) return true; } catch { } await new Promise((r) => setTimeout(r, 250)); }
  return false;
};

const TITLE = 'مكنسة كهربائية لاسلكية ٢٠٠٠ واط';
const Q = encodeURIComponent('مكنسة كهربائية');
const GOV = encodeURIComponent('القاهرة');

try {
  ok('server started', await waitUp());
  const db = new Database(dbPath);
  db.pragma('busy_timeout = 5000');
  const reg = async (name, phone) => (await call('/api/auth/register', 'POST', { name, phone, pin: '482916', code: await codeFor(phone) })).j;
  const seller = await reg('بائع الحذف الحي', '01299991001');
  const buyer = await reg('مشتري الحذف الحي', '01299991002');
  const admin = (await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;
  const meta = (await call('/api/meta')).j;
  const cat = meta.categories[0].id;

  // a listing with a price drop (so it lands on the price-drops surface) and a near-duplicate
  // of the same seller (so dupe-check has something to find)
  const created = await call('/api/listings', 'POST', { title: TITLE, price: 5000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
  const id = created.j.id;
  await call(`/api/listings/${id}`, 'PUT', { price: 3000 }, seller.token);
  await call('/api/listings', 'POST', { title: TITLE + ' استعمال خفيف', price: 4200, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
  await call(`/api/listings/${id}/favorite`, 'POST', null, buyer.token);

  // ---- the surfaces, asked live, before the delete -------------------------
  const feed = async () => ((await call('/api/listings?limit=100')).j.listings || []).map((l) => l.id);
  const search = async () => ((await call(`/api/listings?q=${encodeURIComponent(TITLE)}&limit=100`)).j.listings || []).map((l) => l.id);
  const drops = async () => ((await call('/api/listings/price-drops')).j.listings || []).map((l) => l.id);
  const suggest = async () => ((await call(`/api/search/suggest?q=${Q}`)).j.suggestions || []).map((l) => l.id);
  const hint = async () => (await call(`/api/meta/price-hint?category_id=${cat}&governorate=${GOV}`)).j;
  const guide = async () => ((await call('/api/meta/price-guide')).j.guide || []).find((g) => Number(g.category_id) === Number(cat));
  const smart = async () => (await call(`/api/meta/smart-suggest?title=${Q}`)).j;
  const dupes = async () => ((await call(`/api/my/dupe-check?title=${encodeURIComponent(TITLE + ' استعمال خفيف')}`, 'GET', null, seller.token)).j.dupes || []).map((d) => d.id);
  const analytics = async () => ((await call('/api/my/analytics', 'GET', null, seller.token)).j.price_position || []).map((p) => p.id);
  const compare = async () => ((await call(`/api/compare?ids=${id}`)).j.listings || []).map((l) => l.id);
  const stats = async () => (await call('/api/admin/stats', 'GET', null, admin)).j;
  const adminAnalytics = async () => (await call('/api/admin/analytics?days=30', 'GET', null, admin)).j;

  ok('before: feed', (await feed()).includes(id));
  ok('before: search', (await search()).includes(id));
  ok('before: detail page', (await call(`/api/listings/${id}`)).s === 200);
  ok('before: search suggest', (await suggest()).includes(id));
  ok('before: price drops', (await drops()).includes(id), JSON.stringify(await drops()));
  ok('before: price hint counts it', (await hint()).count >= 1);
  ok('before: price guide counts it', (await guide()).count >= 1);
  ok('before: smart suggest counts it', (await smart()).similar?.count >= 1, JSON.stringify(await smart()));
  ok('before: dupe check finds it', (await dupes()).includes(id), JSON.stringify(await dupes()));
  ok('before: seller analytics shows its price position', (await analytics()).includes(id));
  ok('before: compare shows it', (await compare()).includes(id));
  const s0 = await stats(), a0 = await adminAnalytics(), h0 = await hint(), g0 = await guide(), m0 = await smart();
  ok('before: admin stats counts it active', s0.listings_active >= 1);

  // ---- delete ---------------------------------------------------------------
  const del = softDeleteListing(db, id);
  ok('soft delete succeeded', del.ok === true, JSON.stringify(del));

  // ---- the same surfaces, live, after the delete ---------------------------
  ok('after: feed', !(await feed()).includes(id));
  ok('after: search', !(await search()).includes(id));
  ok('after: detail page is 404', (await call(`/api/listings/${id}`)).s === 404);
  ok('after: search suggest', !(await suggest()).includes(id));
  ok('after: price drops', !(await drops()).includes(id));
  const h1 = await hint(), g1 = await guide(), m1 = await smart();
  ok('after: price hint counts one less', h1.count === h0.count - 1, `${h0.count} -> ${h1.count}`);
  ok('after: price guide counts one less', g1.count === g0.count - 1, `${g0.count} -> ${g1.count}`);
  ok('after: smart suggest counts one less', m1.similar?.count === m0.similar.count - 1, `${m0.similar?.count} -> ${m1.similar?.count}`);
  ok('after: dupe check no longer finds it', !(await dupes()).includes(id));
  ok('after: seller analytics drops its price position', !(await analytics()).includes(id));
  ok('after: compare drops it', !(await compare()).includes(id));
  const s1 = await stats();
  ok('after: admin stats moves it from active to deleted, and not into the moderation count',
    s1.listings_active === s0.listings_active - 1 && s1.listings_deleted === s0.listings_deleted + 1 &&
    s1.listings_hidden === s0.listings_hidden && s1.listings_off_feed === s0.listings_off_feed + 1,
    JSON.stringify({ before: [s0.listings_active, s0.listings_hidden, s0.listings_deleted, s0.listings_off_feed], after: [s1.listings_active, s1.listings_hidden, s1.listings_deleted, s1.listings_off_feed] }));
  const a1 = await adminAnalytics();
  // admin analytics counts every row on purpose (deleted ones stay for the record), so the number
  // must NOT move: that is the documented behaviour of an admin surface, not a leak.
  ok('after: admin analytics still answers and still counts the row', a1.funnel?.listings === a0.funnel?.listings, `${a0.funnel?.listings} -> ${a1.funnel?.listings}`);

  // reporting a listing nobody can see must not open a moderation case
  const rep = await call('/api/reports', 'POST', { listing_id: id, reason: 'other' }, buyer.token);
  ok('after: reporting a deleted listing is refused', rep.s === 404, `${rep.s} ${JSON.stringify(rep.j)}`);

  db.close();
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
