// A counter-offer is an amount of money and a raise on the offer it answers. The route checked neither:
// 250.004 was accepted and stored as 250.004 in the pound column while counter_amount_minor held 25,000,
// and a seller could counter below the offer they had just received.
import gate from '../test/helpers/assert.cjs';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/counter-offer.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const ok = gate.assertion;
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const get = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).j.token;
const cats = (await get('/api/meta')).j.categories[0].id;
const made = await post('/api/listings', { title: 'غسالة للبيع للعرض المضاد', price: 5000, category_id: cats, description: 'غسالة أوتوماتيك', gov: 'الغربية', city: 'المحلة', listing_type: 'sale' }, seller);
ok('listing created at 5,000', (made.s === 200 || made.s === 201) && !!made.j.id, JSON.stringify(made.j).slice(0, 160));
const id = made.j.id;

const phone = '0128' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
const buyer = (await post('/api/auth/register', { name: 'مشتري', phone, pin: '246810', code })).j.token;
const offered = await post(`/api/listings/${id}/offers`, { amount: 3500, note: 'جاهز للدفع' }, buyer);
ok('offer of 3,500 placed', offered.s === 200 || offered.s === 201, JSON.stringify(offered.j).slice(0, 160));
const offerId = offered.j.id || (offered.j.offer && offered.j.offer.id);

const fractional = await post(`/api/offers/${offerId}/respond`, { action: 'counter', counter_amount: 250.004 }, seller);
ok('a counter with a fraction of a piastre is refused', fractional.s === 400 && fractional.j.fields?.[0] === 'counter_amount', JSON.stringify(fractional.j).slice(0, 160));

const lower = await post(`/api/offers/${offerId}/respond`, { action: 'counter', counter_amount: 3000 }, seller);
ok('a counter below the offer it answers is refused', lower.s === 400 && /exceed/.test(String(lower.j.error)), JSON.stringify(lower.j).slice(0, 160));

const equal = await post(`/api/offers/${offerId}/respond`, { action: 'counter', counter_amount: 3500 }, seller);
ok('a counter equal to the offer is refused too', equal.s === 400 && /exceed/.test(String(equal.j.error)), JSON.stringify(equal.j).slice(0, 160));

const good = await post(`/api/offers/${offerId}/respond`, { action: 'counter', counter_amount: 4000 }, seller);
ok('a counter above the offer is accepted', good.s === 200 && good.j.status === 'countered' && !!good.j.new_offer_id, JSON.stringify(good.j).slice(0, 160));

const mine = ((await get('/api/my/offers', buyer)).j.offers || []);
const row = mine.find((o) => o.id === good.j.new_offer_id);
ok('the counter is stored as the seller asked for', row && row.amount === 4000, row ? `amount=${row.amount}` : 'no row');
ok('and its minor twin is the same number in piastres', row && row.amount_minor === 400000, row ? `amount_minor=${row.amount_minor}` : 'no row');

// The other direction. The seller must raise on a buyer's offer; the buyer must come in under the seller's
// counter. Two rules pointing opposite ways, which is why one of them being right says nothing about the
// other - the seller's three cases above would pass even if the buyer's side were never enforced.
const overCounter = await post(`/api/offers/${good.j.new_offer_id}/respond`, { action: 'counter', counter_amount: 4500 }, buyer);
ok('a buyer countering above the seller counter is refused', overCounter.s === 400 && /below/.test(String(overCounter.j.error)), JSON.stringify(overCounter.j).slice(0, 160));

const equalCounter = await post(`/api/offers/${good.j.new_offer_id}/respond`, { action: 'counter', counter_amount: 4000 }, buyer);
ok('a buyer countering at the seller counter is refused too', equalCounter.s === 400 && /below/.test(String(equalCounter.j.error)), JSON.stringify(equalCounter.j).slice(0, 160));

const buyerCounter = await post(`/api/offers/${good.j.new_offer_id}/respond`, { action: 'counter', counter_amount: 3800 }, buyer);
ok('a buyer counter under the seller counter is accepted', buyerCounter.s === 200 && !!buyerCounter.j.new_offer_id, JSON.stringify(buyerCounter.j).slice(0, 160));

// The row the buyer's counter wrote must be a `pending` row: the seller decides next. If it were written
// `counter_pending` the seller would have no answer path, which is the defect this whole flow replaced,
// arriving one turn later from the other side.
const sellerRows = ((await get('/api/my/offers', seller)).j.offers || []);
const back = sellerRows.find((o) => o.id === buyerCounter.j.new_offer_id);
ok('the buyer counter-back is a pending row the seller can answer', back && back.status === 'pending', back ? `status=${back.status}` : 'no row');

gate.report();
if (gate.state.failed) process.exit(1);
