// The four money decisions, each with the exact input the old code got wrong. A round number proves
// nothing about a rounding defect, so every case below plants the value that used to break.
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { createBudget } from '../server/messaging.js';
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/money-decisions.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, j: await r.json().catch(() => null) };
};
if (!process.env.SOUQ_DB) { console.error('needs SOUQ_DB; run through test/with-server.cjs'); process.exit(2); }
const db = new Database(process.env.SOUQ_DB);

// ---- 1. the spend cap: 167 messages of 0.6 EGP ----------------------------------------------------
// The old code summed pounds as floats: 167 x 0.6 came out as 100.19999999999999, and any sum that
// landed a hair under the cap let one more message out. This pins the integer.
const budget = createBudget({ dailyCapEgp: 100, costPerMessageEgp: 0.6 });
const floatSum = Array.from({ length: 167 }, () => 0.6).reduce((a, b) => a + b, 0);
ok('the float sum the old code used is not the exact number', floatSum !== 100.2, String(floatSum));
for (let i = 0; i < 166; i++) budget.record('0100000000' + (i % 10), { cost: 0.6 });
const at166 = budget.snapshot();
ok('166 sends are 9,960 piastres exactly', at166.spend_minor === 9960, JSON.stringify({ minor: at166.spend_minor, spend: at166.spend }));
ok('166 sends are still under the cap', budget.canSend().ok === true, JSON.stringify(budget.canSend()));
budget.record('01000000009', { cost: 0.6 });
const at167 = budget.snapshot();
ok('167 sends are 10,020 piastres exactly', at167.spend_minor === 10020, JSON.stringify({ minor: at167.spend_minor, spend: at167.spend }));
ok('and the cap refuses the next message', budget.canSend().ok === false && budget.canSend().reason === 'daily_spend_cap', JSON.stringify(budget.canSend()));
ok('the cap and the alerts measure the same integer', at167.ratio === 10020 / 10000, String(at167.ratio));

// ---- 2. proposed_rate refuses a fraction of a piastre ---------------------------------------------
let seq = 0;
const phone = () => '0159' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => {
  const p = phone();
  const code = (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code;
  return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code })).j;
};
const seller = await reg('مؤجر');
if (!seller || !seller.token) { console.error('could not register a seller'); process.exit(2); }
const meta = (await call('/api/meta')).j;
const cat = meta.categories.find((c) => c.rent_allowed).id;
const rental = await call('/api/listings', 'POST', { title: 'شقة للإيجار', category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'rent', price: 4000, rent_period: 'month' }, seller.token);
ok('a rental listing exists for the rate cases', rental.s === 201, `${rental.s} ${JSON.stringify(rental.j).slice(0, 100)}`);
const renter = await reg('مستأجر');
const badRate = await call(`/api/listings/${rental.j.id}/rent-requests`, 'POST', { proposed_rate: 3500.004, periods: 3, start_date: '2026-12-20' }, renter.token);
ok('a proposed rate with a fraction of a piastre is refused', badRate.s === 400, `${badRate.s} ${JSON.stringify(badRate.j)}`);
ok('and the refusal names the field', JSON.stringify(badRate.j || {}).includes('proposed_rate'), JSON.stringify(badRate.j));
const goodRate = await call(`/api/listings/${rental.j.id}/rent-requests`, 'POST', { proposed_rate: 3500.5, periods: 3, start_date: '2026-12-20' }, renter.token);
ok('a proposed rate of 3500.5 is still accepted', goodRate.s === 201, `${goodRate.s} ${JSON.stringify(goodRate.j).slice(0, 100)}`);

// ---- 3. the wanted-post notification compares the piastre twins ------------------------------------
// A legacy budget of 249.995 pounds has a twin of 25,000 piastres. Against a 250.00 listing the float
// comparison said "no" (249.995 >= 250 is false) and the wanter was never told; in piastres both sides
// are 25,000 and the answer is yes. The row is planted directly because the route now refuses it.
const listing = db.prepare("SELECT id, price, price_minor, category_id, user_id FROM listings WHERE listing_type='sale' AND price > 0 ORDER BY id DESC LIMIT 1").get();
if (listing) {
  const wanter = db.prepare('SELECT id FROM users WHERE id != ? LIMIT 1').get(listing.user_id);
  const budgetEgp = Number(listing.price) - 0.005; // rounds to the listing's own piastre
  const twin = Math.round(budgetEgp * 100);
  const title = 'مطلوب ' + String(Date.now()).slice(-6);
  const wid = db.prepare('INSERT INTO wanted_posts(user_id,title,category_id,max_budget,governorate,description) VALUES (?,?,?,?,?,?)')
    .run(wanter.id, title, listing.category_id, budgetEgp, 'القاهرة', '').lastInsertRowid;
  db.prepare('UPDATE wanted_posts SET max_budget_minor = ? WHERE id = ?').run(twin, wid);
  ok('the planted budget rounds to the listing price in piastres', twin === (Number.isInteger(listing.price_minor) ? listing.price_minor : Math.round(listing.price * 100)), `${budgetEgp} -> ${twin}`);
  ok('the float comparison the old code used said no', !(budgetEgp >= Number(listing.price)), `${budgetEgp} >= ${listing.price}`);
  // The route is what decides, so the route's own SQL is read and checked, not only a copy of it here.
  // Without this the assertion above would still pass if the route went back to comparing pounds.
  const routeSrc = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const wantsQuery = /const wants = db\.prepare\("SELECT \* FROM wanted_posts[^"]*"\)/.exec(routeSrc);
  ok('the route compares the piastre twins', !!wantsQuery && wantsQuery[0].includes('max_budget_minor'), wantsQuery ? wantsQuery[0].slice(0, 160) : 'query not found');
  ok('and no longer compares the pounds columns', !!wantsQuery && !/max_budget >= \?/.test(wantsQuery[0]), wantsQuery ? wantsQuery[0].slice(0, 160) : 'query not found');
  const matched = db.prepare("SELECT id FROM wanted_posts WHERE status='open' AND category_id=? AND user_id != ? AND (max_budget = 0 OR COALESCE(max_budget_minor, CAST(ROUND(max_budget * 100) AS INTEGER)) >= ?)").all(listing.category_id, listing.user_id, listing.price_minor).some((r) => r.id === wid);
  ok('the piastre comparison the route now runs says yes', matched === true, `wanted ${wid}`);
  db.prepare('DELETE FROM wanted_posts WHERE id=?').run(wid);
}

// ---- 4. rental_total keeps the piastres -----------------------------------------------------------
const owner = db.prepare("SELECT user_id FROM listings WHERE listing_type='rent' ORDER BY id DESC LIMIT 1").get();
const before = (await call('/api/my/analytics', 'GET', null, seller.token)).j;
const rentListing = db.prepare("SELECT id FROM listings WHERE listing_type='rent' AND user_id=? ORDER BY id DESC LIMIT 1").get(owner.user_id) || db.prepare("SELECT id FROM listings WHERE listing_type='rent' ORDER BY id DESC LIMIT 1").get();
// 250.75 x 3 periods = 752.25 EGP, the shape architect measured: a total that is not a whole pound
const rid = db.prepare("INSERT INTO rent_requests(listing_id,renter_id,start_date,periods,total,rate,status) VALUES (?,?,?,?,?,?,'accepted')")
  .run(rentListing.id, seller.user.id, '2026-12-20', 3, 752.25, 250.75).lastInsertRowid;
db.prepare('UPDATE rent_requests SET total_minor = ? WHERE id = ?').run(75225, rid);
const after = (await call('/api/my/analytics', 'GET', null, seller.token)).j;
const deltaMinor = (after.revenue.rental_total_minor || 0) - (before.revenue.rental_total_minor || 0);
ok('the rental total is measured in piastres', deltaMinor === 75225, JSON.stringify({ deltaMinor, before: before.revenue.rental_total, after: after.revenue.rental_total }));
ok('and the pounds value keeps its paisa instead of rounding to 753', Math.abs(after.revenue.rental_total - before.revenue.rental_total - 752.25) < 1e-9, JSON.stringify({ before: before.revenue.rental_total, after: after.revenue.rental_total }));
db.prepare('DELETE FROM rent_requests WHERE id=?').run(rid);

gate.report();
process.exit(gate.state.failed ? 1 : 0);
