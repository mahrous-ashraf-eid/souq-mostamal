// The repeat-sale defect, end to end, through the real routes: a listing sold, reposted and sold again must
// record two sales, keep the first row byte-identical, and never let a retry or a stale request rewrite history.
//
// Also covers: an unpriced first sale (the seller's اتباع button), retried confirmations, the stored handover
// link, untracked legacy rows being read-only, restoring a hidden listing without a new cycle, counters
// inheriting their offer's cycle, the admin counts, and migration 30's shape.
//
// Synthetic data only. The server's own database file is opened read-only for inspection (process.env.SOUQ_DB,
// set by the harness) and, for the legacy cases, written to deliberately - that is how a pre-upgrade row is
// simulated without pretending an API can produce one.
import gate from '../test/helpers/assert.cjs';
import Database from 'better-sqlite3';

const B = process.env.BASE;
if (!B) { console.error('tests/sale-cycle.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const ok = gate.assertion;
const DB = process.env.SOUQ_DB;
if (!DB) { console.error('tests/sale-cycle.test.mjs needs SOUQ_DB'); process.exit(2); }
const db = new Database(DB);
db.pragma('busy_timeout = 4000');

const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const get = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const buyerCache = new Map();
async function buyer(tag) {
  // One account per tag. The OTP route allows 20 starts per IP per hour (server/index.js OTP_IP_MAX), and a
  // file that registers a new person for every case would spend that budget and then fail on a 429 that has
  // nothing to do with what it is testing.
  if (buyerCache.has(tag)) return buyerCache.get(tag);
  const phone = '0128' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
  const r = await post('/api/auth/register', { name: 'buyer ' + tag, phone, pin: '135790', code });
  if (!r.j.token) throw new Error('register failed ' + r.s + ' ' + JSON.stringify(r.j));
  const made = { token: r.j.token, id: r.j.user?.id ?? db.prepare('SELECT id FROM users WHERE phone=?').get(phone).id };
  buyerCache.set(tag, made);
  return made;
}
const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).j.token;
const admin = (await post('/api/auth/login', { phone: '01000000000', pin: '0000' })).j.token;
ok('seller and admin signed in', !!seller && !!admin);
const cat = (await get('/api/meta')).j.categories[0].id;
const sellerId = db.prepare("SELECT id FROM users WHERE phone='01110000001'").get().id;

async function freshSeller(tag) {
  const phone = '0127' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
  const r = await post('/api/auth/register', { name: 'seller ' + tag, phone, pin: '135790', code });
  if (!r.j.token) throw new Error('seller register failed ' + r.s + ' ' + JSON.stringify(r.j));
  return { token: r.j.token, id: r.j.user?.id ?? db.prepare('SELECT id FROM users WHERE phone=?').get(phone).id };
}
async function publish(title, price, token = seller) {
  const r = await post('/api/listings', { title, price, category_id: cat, description: 'وصف كافٍ للإعلان', gov: 'الغربية', city: 'المحلة', listing_type: 'sale' }, token);
  if (!(r.s === 201 || r.s === 200)) throw new Error('publish failed ' + r.s + ' ' + JSON.stringify(r.j));
  return r.j.id;
}
const saleRows = (id) => db.prepare('SELECT * FROM sales WHERE listing_id=? ORDER BY id').all(id);
const revenue = async (token = seller) => (await get('/api/my/analytics', token)).j.revenue || {};
const cycleOfListing = (id) => db.prepare('SELECT sale_cycle FROM listings WHERE id=?').get(id).sale_cycle;

// ---- 1. priced first sale, repost, second sale: a seller starting at zero, lifetime totals ----
{
  const s1 = await freshSeller('S1');
  const id = await publish('دراجة سباق للاتفاق', 5000, s1.token);
  const a = await buyer('A1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 3500 }, a.token);
  await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, s1.token);
  const c1 = await post(`/api/offers/${off.j.id}/confirm`, {}, a.token);
  const first = saleRows(id);
  ok('first sale recorded at 3,500 on a tracked cycle', c1.s === 200 && first.length === 1 && first[0].price_minor === 350000 && first[0].sale_cycle !== null, JSON.stringify(first));
  const cycle1 = first[0].sale_cycle;
  const afterFirst = await revenue(s1.token);
  ok('a seller with one sale reads one sale and 3,500', Number(afterFirst.sold_count) === 1 && Number(afterFirst.sold_total) === 3500,
    JSON.stringify(afterFirst));
  const rep = await post(`/api/listings/${id}/repost`, { expected_cycle: cycle1 }, s1.token);
  ok('repost of a sold listing mints a different token', rep.s === 200 && rep.j.new_cycle === true && rep.j.cycle !== cycle1, JSON.stringify(rep.j));
  const r2 = await post(`/api/listings/${id}/repost`, { expected_cycle: rep.j.cycle }, s1.token);
  ok('a repeated repost of an active listing renews it without advancing the cycle',
    r2.s === 200 && r2.j.renewed === true && Number(r2.j.cycle) === Number(rep.j.cycle), JSON.stringify(r2.j));
  const b2 = await buyer('B1');
  const off2 = await post(`/api/listings/${id}/offers`, { amount: 4000 }, b2.token);
  await post(`/api/offers/${off2.j.id}/respond`, { action: 'accept' }, s1.token);
  const c2 = await post(`/api/offers/${off2.j.id}/confirm`, {}, b2.token);
  const rows = saleRows(id);
  const after = await revenue(s1.token);
  ok('the second sale is recorded, not dropped', c2.s === 200 && rows.length === 2, JSON.stringify(rows));
  ok('the two sales carry different cycles', rows[0].sale_cycle !== rows[1].sale_cycle, JSON.stringify(rows.map(r => r.sale_cycle)));
  ok('the first sale row is byte-identical', JSON.stringify(rows[0]) === JSON.stringify(first[0]), JSON.stringify(rows[0]));
  ok('the seller lifetime total is the sum of both sales: 2 sales, 7,500',
    Number(after.sold_count) === 2 && Number(after.sold_total) === 7500 && Number(after.sold_priced_count) === 2,
    JSON.stringify(after));
  ok('and nothing is reported as unknown-priced', Number(after.sold_unknown_price) === 0, JSON.stringify(after));
}

// ---- 2. unpriced first sale by اتباع, repost, second sale: lifetime totals on a fresh seller ----
{
  const s2 = await freshSeller('S2');
  const id = await publish('ثلاجة ١٤ قدم للاتفاق', 6000, s2.token);
  const sold = await post(`/api/listings/${id}/sold`, {}, s2.token);
  const first = saleRows(id);
  ok('the اتباع button records an unrecorded sale on a tracked cycle', sold.s === 200 && first.length === 1 && first[0].price_minor === null && first[0].offer_id === null && first[0].sale_cycle !== null, JSON.stringify(first));
  const again = await post(`/api/listings/${id}/sold`, {}, s2.token);
  ok('a repeated mark-sold returns the same sale and rewrites nothing', again.s === 200 && again.j.already === true && again.j.sale_id === first[0].id && JSON.stringify(saleRows(id)) === JSON.stringify(first), JSON.stringify(again.j));
  await post(`/api/listings/${id}/repost`, { expected_cycle: cycleOfListing(id) }, s2.token);
  const b = await buyer('B2');
  const off = await post(`/api/listings/${id}/offers`, { amount: 4000 }, b.token);
  await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, s2.token);
  const conf = await post(`/api/offers/${off.j.id}/confirm`, {}, b.token);
  const rows = saleRows(id);
  ok('the second sale is recorded next to the unrecorded one', conf.s === 200 && rows.length === 2 && rows[1].price_minor === 400000, JSON.stringify(rows));
  ok('the unrecorded first sale is untouched', JSON.stringify(rows[0]) === JSON.stringify(first[0]), JSON.stringify(rows[0]));
  const rev = await revenue(s2.token);
  ok('the seller reads two sales: 4,000 known and one unknown price',
    Number(rev.sold_count) === 2 && Number(rev.sold_total) === 4000 && Number(rev.sold_unknown_price) === 1 && Number(rev.sold_priced_count) === 1,
    JSON.stringify(rev));
}

// ---- 3. an unlinked placeholder is never taken by a later confirmation ----
{
  const id = await publish('مكتب خشب للاتفاق', 3400);
  const b = await buyer('B3');
  const off = await post(`/api/listings/${id}/offers`, { amount: 3000 }, b.token);
  const sold = await post(`/api/listings/${id}/sold`, {}, seller);   // no buyer named: unlinked
  const placeholder = saleRows(id)[0];
  ok('the direct sale mints its own cycle over the pending offer', sold.s === 200 && placeholder.price_minor === null && placeholder.offer_id === null && placeholder.sale_cycle !== null,
    `${JSON.stringify(sold.j)} ${JSON.stringify(placeholder)}`);
  const conf = await post(`/api/offers/${off.j.id}/confirm`, {}, b.token);
  ok('a confirmation cannot take an unlinked placeholder', conf.s === 409 && JSON.stringify(saleRows(id)[0]) === JSON.stringify(placeholder),
    `${conf.s} ${JSON.stringify(conf.j)}`);
  const acc = await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, seller);
  ok('the pending offer from the old cycle cannot be accepted either', acc.s === 409, `${acc.s}`);
}

// ---- 3b. a placeholder in the SAME cycle is still never taken (defence in depth) ----
// No route can produce this shape today: /sold always mints a new cycle, so its placeholder is never in the
// cycle of an accepted offer. The row is written here directly to prove the takeover guard bites if it ever is.
{
  const id = await publish('ساعة يد للاتفاق', 4200);
  const b = await buyer('B5');
  const off = await post(`/api/listings/${id}/offers`, { amount: 3900 }, b.token);
  await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, seller);
  const cycle = db.prepare('SELECT sale_cycle FROM listings WHERE id=?').get(id).sale_cycle;
  const ins = db.prepare("INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, sale_cycle) VALUES (?,NULL,?,NULL,NULL,'unrecorded',datetime('now'),?)").run(id, sellerId, cycle);
  const placeholder = db.prepare('SELECT * FROM sales WHERE id=?').get(ins.lastInsertRowid);
  const dealsBefore = db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(b.id).d;
  const conf = await post(`/api/offers/${off.j.id}/confirm`, {}, b.token);
  const after = db.prepare('SELECT * FROM sales WHERE id=?').get(ins.lastInsertRowid);
  const dealsAfter = db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(b.id).d;
  ok('a same-cycle unlinked placeholder is not taken over', conf.s === 409 && JSON.stringify(after) === JSON.stringify(placeholder), `${conf.s} ${JSON.stringify(conf.j)}`);
  ok('and the refusal counts nothing', dealsAfter === dealsBefore, `${dealsBefore}->${dealsAfter}`);
}

// ---- 4. the stored handover link, and a retried confirmation ----
{
  const id = await publish('موبايل للاتفاق', 9000);
  const b = await buyer('B4');
  await post(`/api/conversations`, {}, b.token);               // no-op if not a route; conversation is opened by the offer below
  const off = await post(`/api/listings/${id}/offers`, { amount: 8500 }, b.token);
  await post(`/api/offers/${off.j.id}/respond`, { action: 'decline' }, seller);
  // the seller's own handover path: name the buyer, which writes an accepted handover offer inside the sale
  const sold = await post(`/api/listings/${id}/sold`, { buyer_id: b.id }, seller);
  const rows = saleRows(id);
  ok('mark-sold with a buyer links the sale to the handover offer', sold.s === 200 && rows.length === 1 && rows[0].offer_id === sold.j.handover_offer_id,
    `${JSON.stringify(sold.j)} ${JSON.stringify(rows)}`);
  const conf = await post(`/api/offers/${sold.j.handover_offer_id}/confirm`, {}, b.token);
  const after = saleRows(id);
  ok('the buyer confirmation prices that same row', conf.s === 200 && after.length === 1 && after[0].id === rows[0].id && after[0].price_minor === 900000,
    `${conf.s} ${JSON.stringify(after)}`);
  const dealsBefore = db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(b.id).d;
  const retry = await post(`/api/offers/${sold.j.handover_offer_id}/confirm`, {}, b.token);
  const dealsAfter = db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(b.id).d;
  ok('a retried confirmation is refused and counts nothing twice', retry.s === 409 && dealsAfter === dealsBefore, `${retry.s} ${dealsBefore}->${dealsAfter}`);
}

// ---- 5. untracked legacy rows are read-only, and do not block a fresh offer ----
{
  const id = await publish('سجادة للاتفاق', 2000);
  const a = await buyer('L1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 1800 }, a.token);
  // simulate a pre-upgrade row: untracked listing, untracked offer
  db.prepare('UPDATE listings SET sale_cycle=NULL WHERE id=?').run(id);
  db.prepare('UPDATE offers SET sale_cycle=NULL WHERE id=?').run(off.j.id);
  const acc = await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, seller);
  const wd = await post(`/api/offers/${off.j.id}/respond`, { action: 'withdraw' }, a.token);
  ok('an untracked offer cannot be accepted', acc.s === 409 && acc.j.error === 'legacy offer - read-only', JSON.stringify(acc.j));
  ok('and cannot be withdrawn by its own proposer', wd.s === 409, JSON.stringify(wd.j));
  const mine = await get('/api/my/offers', a.token);
  const legacyRow = mine.j.offers.find((o) => o.id === off.j.id);
  ok('the untracked offer is shown as read-only', !!legacyRow && legacyRow.actionable === false && legacyRow.respondable === false,
    JSON.stringify(legacyRow && { actionable: legacyRow.actionable, respondable: legacyRow.respondable }));
  const fresh = await post(`/api/listings/${id}/offers`, { amount: 1900 }, a.token);
  ok('the same buyer can start a fresh tracked negotiation', fresh.s === 201, `${fresh.s} ${JSON.stringify(fresh.j)}`);
  const stamped = db.prepare('SELECT sale_cycle FROM offers WHERE id=?').get(fresh.j.id).sale_cycle;
  ok('the fresh offer carries a minted cycle', stamped !== null, String(stamped));
}

// ---- 6. restoring a non-active listing (rented, returned) keeps the cycle and the live negotiation ----
{
  const id = await publish('كرسي مكتب للاتفاق', 1500);
  const a = await buyer('H1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 1400 }, a.token);
  const cycle = db.prepare('SELECT sale_cycle FROM listings WHERE id=?').get(id).sale_cycle;
  db.prepare("UPDATE listings SET status='rented' WHERE id=?").run(id);
  const rep = await post(`/api/listings/${id}/repost`, {}, seller);
  const after = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(id);
  ok('restoring a non-active listing keeps its cycle', rep.s === 200 && after.status === 'active' && after.sale_cycle === cycle, JSON.stringify(rep.j));
  const mine = await get('/api/my/offers', a.token);
  const row = mine.j.offers.find((o) => o.id === off.j.id);
  ok('and its live offer stays actionable', !!row && row.actionable === true, JSON.stringify(row && row.actionable));
}

// ---- 7. a counter inherits the cycle of the offer it answers ----
{
  const id = await publish('طقم أدوات للاتفاق', 1200);
  const a = await buyer('C1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 1000 }, a.token);
  const counter = await post(`/api/offers/${off.j.id}/respond`, { action: 'counter', counter_amount: 1150 }, seller);
  const newRow = db.prepare('SELECT sale_cycle, status FROM offers WHERE id=?').get(counter.j.new_offer_id);
  const orig = db.prepare('SELECT sale_cycle FROM offers WHERE id=?').get(off.j.id);
  ok('the counter carries the same cycle', counter.s === 200 && newRow.sale_cycle === orig.sale_cycle, `${newRow.sale_cycle} vs ${orig.sale_cycle}`);
}

// ---- 8. the admin counts separate actionable from legacy ----
{
  const id = await publish('نظارة شمس للاتفاق', 900);
  const a = await buyer('D1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 800 }, a.token);
  const before = (await get('/api/admin/stats', admin)).j;
  db.prepare('UPDATE offers SET sale_cycle=NULL WHERE id=?').run(off.j.id);
  const after = (await get('/api/admin/stats', admin)).j;
  ok('an untracked pending offer leaves the actionable count', Number(after.offers_pending) === Number(before.offers_pending) - 1,
    `${before.offers_pending} -> ${after.offers_pending}`);
  ok('and appears in the read-only count instead', Number(after.offers_legacy_readonly) === Number(before.offers_legacy_readonly) + 1,
    `${before.offers_legacy_readonly} -> ${after.offers_legacy_readonly}`);
}

// ---- 9. migration 30's shape ----
{
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  ok('listings, offers and sales all carry a cycle column', ['listings', 'offers', 'sales'].every((t) => cols(t).includes('sale_cycle')));
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='sales'").all().map((r) => r.name);
  ok('the one-untracked-row-per-listing index exists', idx.includes('idx_sales_one_untracked'), idx.join(','));
  // a second untracked row for one listing is refused by that index, not by the route
  const id = await publish('إعلان للفحص البنيوي', 700);
  db.prepare("INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, sale_cycle) VALUES (?,NULL,?,NULL,NULL,'unrecorded',datetime('now'),NULL)").run(id, sellerId);
  let threw = false;
  try {
    db.prepare("INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, sale_cycle) VALUES (?,NULL,?,NULL,NULL,'unrecorded',datetime('now'),NULL)").run(id, sellerId);
  } catch (e) { threw = String(e.message).includes('UNIQUE'); }
  ok('a second untracked sale row for one listing is refused', threw);
  db.prepare('DELETE FROM sales WHERE listing_id=?').run(id);
}

// ---- 10. stale writes that carry the cycle they meant: no state, sale or counter changes ----
{
  const s = await freshSeller('S3');
  const id = await publish('مروحة ستاند للاتفاق', 2200, s.token);
  const sold1 = await post(`/api/listings/${id}/sold`, {}, s.token);
  const c1 = cycleOfListing(id);
  const rep = await post(`/api/listings/${id}/repost`, { expected_cycle: c1 }, s.token);
  const c2 = rep.j.cycle;
  ok('the relist moved the listing to a new cycle', c2 !== c1, `${c1} -> ${c2}`);
  const rowsBefore = saleRows(id);
  const dealsBefore = db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(s.id).d;
  // an old mark-sold request, replayed after the relist
  const stale = await post(`/api/listings/${id}/sold`, { expected_cycle: c1 }, s.token);
  const st = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(id);
  ok('a stale mark-sold is refused', stale.s === 409 && stale.j.error === 'listing changed, reload', `${stale.s} ${JSON.stringify(stale.j)}`);
  ok('and it changes no state, no sale and no counter',
    st.status === 'active' && Number(st.sale_cycle) === Number(c2) && JSON.stringify(saleRows(id)) === JSON.stringify(rowsBefore)
      && db.prepare('SELECT deals_completed d FROM users WHERE id=?').get(s.id).d === dealsBefore,
    `${st.status} cycle ${st.sale_cycle} rows ${saleRows(id).length}`);

  // A sale is recorded on the cycle the relist minted; the token advances at the RELIST, not at the sale.
  // So the second sale sits on c2. Sell it, relist again (c3), sell again, and only then replay the repost
  // that meant c2: that is the request that is genuinely older than the listing it touches.
  const b = await buyer('ST1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 2000 }, b.token);
  await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, s.token);
  await post(`/api/offers/${off.j.id}/confirm`, {}, b.token);
  ok('the second sale is recorded on the relisted cycle', saleRows(id).length === 2 && Number(cycleOfListing(id)) === Number(c2),
    `${saleRows(id).length} rows, cycle ${cycleOfListing(id)}`);
  const rep2 = await post(`/api/listings/${id}/repost`, { expected_cycle: c2 }, s.token);
  const c3 = rep2.j.cycle;
  const b3 = await buyer('ST2');
  const off3 = await post(`/api/listings/${id}/offers`, { amount: 1900 }, b3.token);
  await post(`/api/offers/${off3.j.id}/respond`, { action: 'accept' }, s.token);
  await post(`/api/offers/${off3.j.id}/confirm`, {}, b3.token);
  const rowsAfterSale = saleRows(id);
  ok('the third sale is on the newest cycle', rowsAfterSale.length === 3 && Number(cycleOfListing(id)) === Number(c3),
    `${rowsAfterSale.length} rows, cycle ${cycleOfListing(id)} of ${c3}`);
  const staleRepost = await post(`/api/listings/${id}/repost`, { expected_cycle: c2 }, s.token);
  const st2 = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(id);
  ok('a repost that meant an older cycle is refused', staleRepost.s === 409 && staleRepost.j.error === 'listing changed, reload', `${staleRepost.s} ${JSON.stringify(staleRepost.j)}`);
  ok('and the sold listing and all three sales are untouched',
    st2.status === 'sold' && Number(st2.sale_cycle) === Number(c3) && JSON.stringify(saleRows(id)) === JSON.stringify(rowsAfterSale),
    `${st2.status} cycle ${st2.sale_cycle}`);

  // a caller that sends no cycle at all (a page loaded before the listing had one): the status guards still
  // make a repeated mark-sold stable. A stale repost from such a page cannot be told apart from a real one -
  // that limit is stated in the report, not hidden here.
  const noToken = await post(`/api/listings/${id}/sold`, {}, s.token);
  const current = saleRows(id).find((r) => Number(r.sale_cycle) === Number(c3));
  ok('a caller with no cycle gets the stable already-sold answer', noToken.s === 200 && noToken.j.already === true
    && Number(noToken.j.sale_id) === Number(current.id), JSON.stringify(noToken.j));
}

// ---- 11. a hidden listing: the owner cannot restore it, the admin can, and no cycle moves ----
{
  const s = await freshSeller('S4');
  const id = await publish('شفاط مطبخ للاتفاق', 1800, s.token);
  const c = cycleOfListing(id);
  db.prepare("UPDATE listings SET status='hidden' WHERE id=?").run(id);
  const owner = await post(`/api/listings/${id}/repost`, {}, s.token);
  const afterOwner = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(id);
  ok('the owner cannot restore a hidden listing', owner.s === 403 && owner.j.error === 'under moderation', `${owner.s} ${JSON.stringify(owner.j)}`);
  ok('and nothing moved', afterOwner.status === 'hidden' && Number(afterOwner.sale_cycle) === Number(c) && saleRows(id).length === 0,
    `${afterOwner.status} cycle ${afterOwner.sale_cycle}`);
  const adminRepost = await post(`/api/listings/${id}/repost`, {}, admin);
  const afterAdmin = db.prepare('SELECT status, sale_cycle FROM listings WHERE id=?').get(id);
  ok('the admin restores it on the same cycle', adminRepost.s === 200 && afterAdmin.status === 'active'
    && Number(afterAdmin.sale_cycle) === Number(c) && saleRows(id).length === 0,
    `${adminRepost.s} ${afterAdmin.status} cycle ${afterAdmin.sale_cycle}`);
}

// ---- 12. a repeated mark-sold: linked hands back the same link, unlinked hands back none ----
{
  const s = await freshSeller('S5');
  const linked = await publish('طقم صيني للاتفاق', 3300, s.token);
  const bl = await buyer('K1');
  await post(`/api/listings/${linked}/offers`, { amount: 3000 }, bl.token);   // opens the conversation
  const soldL = await post(`/api/listings/${linked}/sold`, { buyer_id: bl.id }, s.token);
  const againL = await post(`/api/listings/${linked}/sold`, { buyer_id: bl.id }, s.token);
  ok('a repeated linked mark-sold returns the same sale and the same handover offer',
    againL.s === 200 && againL.j.already === true && Number(againL.j.sale_id) === Number(soldL.j.sale_id)
      && Number(againL.j.handover_offer_id) === Number(soldL.j.handover_offer_id) && Number(againL.j.handover_offer_id) > 0,
    `${JSON.stringify(soldL.j)} -> ${JSON.stringify(againL.j)}`);
  ok('and it wrote no second sale row', saleRows(linked).length === 1, String(saleRows(linked).length));

  const unlinked = await publish('سلة مهملات للاتفاق', 300, s.token);
  const soldU = await post(`/api/listings/${unlinked}/sold`, {}, s.token);
  const againU = await post(`/api/listings/${unlinked}/sold`, {}, s.token);
  ok('a repeated unlinked mark-sold returns the same sale and no link',
    againU.s === 200 && againU.j.already === true && Number(againU.j.sale_id) === Number(soldU.j.sale_id) && againU.j.handover_offer_id === null,
    `${JSON.stringify(soldU.j)} -> ${JSON.stringify(againU.j)}`);
  ok('and it wrote no second sale row either', saleRows(unlinked).length === 1, String(saleRows(unlinked).length));
}

// ---- 13. a pending offer in the cycle of a direct sale: no accept, no counter, but still closable ----
// `/sold` mints a cycle; on a listing that already has a pending offer the cycle already exists, so the sale
// lands on the SAME cycle as the offer. The cycle alone then says "current" while the ad is sold - which used to
// leave accept and counter on screen and count the offer in the moderator's actionable queue.
{
  const s = await freshSeller('S6');
  const id = await publish('بطارية عربية للاتفاق', 2800, s.token);
  const b1 = await buyer('A1');
  const off = await post(`/api/listings/${id}/offers`, { amount: 2500 }, b1.token);
  const cycle = cycleOfListing(id);
  const statsBefore = (await get('/api/admin/stats', admin)).j;
  const sold = await post(`/api/listings/${id}/sold`, {}, s.token);
  ok('a direct sale lands on the pending offer\'s cycle', sold.s === 200 && Number(sold.j.cycle) === Number(cycle),
    `${JSON.stringify(sold.j)} cycle ${cycle}`);

  const mine = (await get('/api/my/offers', b1.token)).j.offers.find((o) => Number(o.id) === Number(off.j.id));
  ok('the offer is current-cycle but not actionable', !!mine && mine.respondable === true && mine.actionable === false,
    JSON.stringify(mine && { respondable: mine.respondable, actionable: mine.actionable }));

  const conv = db.prepare('SELECT id FROM conversations WHERE listing_id=? AND buyer_id=?').get(id, b1.id);
  if (conv) {
    const msgs = (await get(`/api/conversations/${conv.id}/messages`, b1.token)).j;
    const row = (msgs.offers || []).find((o) => Number(o.id) === Number(off.j.id));
    ok('the chat card carries the same two flags', !!row && row.respondable === true && row.actionable === false,
      JSON.stringify(row && { respondable: row.respondable, actionable: row.actionable }));
  } else {
    ok('the chat card carries the same two flags', false, 'no conversation row was created for the offer');
  }

  const statsAfter = (await get('/api/admin/stats', admin)).j;
  ok('the moderator queue stops counting it once the ad is sold',
    Number(statsAfter.offers_pending) === Number(statsBefore.offers_pending) - 1,
    `${statsBefore.offers_pending} -> ${statsAfter.offers_pending}`);

  const acc = await post(`/api/offers/${off.j.id}/respond`, { action: 'accept' }, s.token);
  ok('accept is refused on a sold ad', acc.s === 409 && acc.j.error === 'listing not active', `${acc.s} ${JSON.stringify(acc.j)}`);
  const cnt = await post(`/api/offers/${off.j.id}/respond`, { action: 'counter', counter_amount: 2700 }, s.token);
  ok('counter is refused on a sold ad', cnt.s === 409 && cnt.j.error === 'listing not active', `${cnt.s} ${JSON.stringify(cnt.j)}`);
  const wd = await post(`/api/offers/${off.j.id}/respond`, { action: 'withdraw' }, b1.token);
  ok('the buyer can still withdraw and close it out', wd.s === 200 && wd.j.status === 'withdrawn', `${wd.s} ${JSON.stringify(wd.j)}`);

  // decline, on its own listing, for the side that was asked
  const id2 = await publish('شاحن لابتوب للاتفاق', 900, s.token);
  const b2 = await buyer('B1');
  const off2 = await post(`/api/listings/${id2}/offers`, { amount: 800 }, b2.token);
  await post(`/api/listings/${id2}/sold`, {}, s.token);
  const dec = await post(`/api/offers/${off2.j.id}/respond`, { action: 'decline' }, s.token);
  ok('the seller can still decline on a sold ad', dec.s === 200 && dec.j.status === 'declined', `${dec.s} ${JSON.stringify(dec.j)}`);

  // the sold repost must change the row it meant to change: the status really moves and the cycle advances
  const before = db.prepare('SELECT status, sale_cycle, created_at FROM listings WHERE id=?').get(id2);
  const rep = await post(`/api/listings/${id2}/repost`, {}, s.token);
  const after = db.prepare('SELECT status, sale_cycle, created_at FROM listings WHERE id=?').get(id2);
  ok('a sold repost moves the listing it names', rep.s === 200 && before.status === 'sold' && after.status === 'active'
    && Number(after.sale_cycle) === Number(rep.j.cycle) && Number(after.sale_cycle) > Number(before.sale_cycle),
    `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
}

// The canonical ending every gate script uses: the summary line and the exit status the suite reads.
gate.report();
process.exit(gate.failed ? 1 : 0);
