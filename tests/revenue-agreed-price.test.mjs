// The owner's revenue number has to be what a sale went for, not what it was listed at.
//
// Measured on this tree before the fix: a listing at 5,000 with a 3,500 offer accepted came back from
// GET /api/my/analytics as sold_total 5,000. The agreed price lives only in the accepted offer (there is
// no sale table and no order table), so summing listings.price reported the asking price and read high on
// every sale with haggling. This test drives the real routes and reads the number the dashboard reads.
import gate from '../test/helpers/assert.cjs';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/revenue-agreed-price.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
// Counted through the suite's helper, so the number this script states is emitted by the call that
// decided each assertion and the harness checks it against the printed lines in both directions.
const ok = gate.assertion;
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const get = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).j.token;
ok('seller signed in', !!seller);

// A baseline first: the demo seller may already have sold listings, and the assertion that matters is
// the DELTA this sale adds, not an absolute the seed can move.
const before = ((await get('/api/my/analytics', seller)).j.revenue || {}).sold_total || 0;

const cats = (await get('/api/meta')).j.categories[0].id;
const made = await post('/api/listings', { title: 'تلفزيون للبيع سعر اتفاق', price: 5000, category_id: cats, description: 'شاشة ٤٣ بوصة', gov: 'الغربية', city: 'المحلة', listing_type: 'sale' }, seller);
ok('listing created at 5,000', (made.s === 200 || made.s === 201) && !!made.j.id, JSON.stringify(made.j).slice(0, 200));
const listingId = made.j.id;

const phone = '0126' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
const buyer = (await post('/api/auth/register', { name: 'مشتري', phone, pin: '246810', code })).j.token;
ok('buyer registered', !!buyer);

const offered = await post(`/api/listings/${listingId}/offers`, { amount: 3500, note: 'دفع فوري' }, buyer);
ok('offer of 3,500 placed', offered.s === 200 || offered.s === 201, JSON.stringify(offered.j).slice(0, 200));
const offerId = offered.j.id || (offered.j.offer && offered.j.offer.id);

const accepted = await post(`/api/offers/${offerId}/respond`, { action: 'accept' }, seller);
ok('seller accepted the 3,500 offer', accepted.s === 200 && accepted.j.status === 'accepted', JSON.stringify(accepted.j).slice(0, 200));

// CHANGED with the decision, and the reason written here because a test that changes silently is how the
// suite stops meaning anything (plan section 14.1). This file used to accept the offer and read the
// dashboard, because the interim fix measured revenue from the accepted offer. Migration 25 moved the
// measurement to sale rows, written when the BUYER CONFIRMS RECEIPT - so accepting the offer now has to
// move nothing, and the same 3,500 has to appear after the confirmation. Both halves are asserted, which
// is stronger than what was here before: the old version could not tell a correct number from a number
// that moved too early.
const acceptedOnly = await get('/api/my/analytics', seller);
ok('an accepted offer is not a sale: revenue has not moved yet', (acceptedOnly.j.revenue || {}).sold_total - before === 0, `delta=${(acceptedOnly.j.revenue || {}).sold_total - before}`);

const confirmed = await post(`/api/offers/${offerId}/confirm`, {}, buyer);
ok('the buyer confirmed receipt', confirmed.s === 200 && confirmed.j.confirmed === true, JSON.stringify(confirmed.j).slice(0, 200));

const an = await get('/api/my/analytics', seller);
const rev = an.j.revenue || {};
ok('the dashboard reports the agreed price, not the asking price', rev.sold_total - before === 3500, `before=${before} after=${rev.sold_total} delta=${rev.sold_total - before}`);
ok('the sale is still counted once', rev.sold_count >= 1, `sold_count=${rev.sold_count}`);
// The average has to move with the total, or the two numbers describe different things.
ok('sold_avg is the agreed price divided by the sold count', rev.sold_avg === Math.round(rev.sold_total / rev.sold_count), `sold_avg=${rev.sold_avg} total=${rev.sold_total} count=${rev.sold_count}`);

gate.report();
if (gate.state.failed) process.exit(1);
