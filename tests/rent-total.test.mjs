// A rental request has to cost what its rate says it costs.
//
// Measured on this tree before the fix: a listing at 250.75/month, three periods, stored total 752 while
// rate_minor x periods is 75,225 piastres. The request did not equal its own rate times its duration, and
// migration 12 logs that difference without failing, so it would have sat in the data quietly.
import gate from '../test/helpers/assert.cjs';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/rent-total.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const ok = gate.assertion;
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const get = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const seller = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).j.token;
// A rental has to be in a category the rent policy allows: /api/meta says which with rent_allowed.
const cats = ((await get('/api/meta')).j.categories.find((c) => c.rent_allowed) || {}).id;
const made = await post('/api/listings', {
  title: 'شقة للإيجار سعر بالقرش', price: 250.75, category_id: cats, description: 'سكن عائلي',
  gov: 'الغربية', city: 'المحلة', listing_type: 'rent', rent_period: 'month', rent_min: 1, rent_max: 12,
}, seller);
ok('rental listing created at 250.75 per month', (made.s === 200 || made.s === 201) && !!made.j.id, JSON.stringify(made.j).slice(0, 200));
const id = made.j.id;

const phone = '0127' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
const code = (await post('/api/auth/otp/start', { phone })).j.demo_code;
const renter = (await post('/api/auth/register', { name: 'مستأجر', phone, pin: '246810', code })).j.token;
ok('renter registered', !!renter);

const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const req = await post(`/api/listings/${id}/rent-requests`, { periods: 3, start_date: tomorrow }, renter);
ok('request accepted', req.s === 201, JSON.stringify(req.j).slice(0, 200));
ok('the total is the rate times the periods', req.j.total === 752.25, `total=${req.j.total} rate=${req.j.rate} periods=3`);
ok('and the rate is stored as it was asked for', req.j.rate === 250.75, `rate=${req.j.rate}`);

// The stored row, read back through the API the renter uses: both money columns have to agree with the
// arithmetic, not just with each other.
const mine = (await get('/api/rent-requests', renter)).j.outgoing || [];
const row = mine.find((r) => r.id === req.j.id);
ok('the stored row is readable', !!row);
ok('total x 100 is rate_minor x periods', row && Math.round(row.total * 100) === Math.round(row.rate * 100) * row.periods, row ? `total=${row.total} rate=${row.rate} periods=${row.periods} total_minor=${row.total_minor} rate_minor=${row.rate_minor}` : 'no row');
ok('the minor twins agree with their columns', row && row.total_minor === Math.round(row.total * 100) && row.rate_minor === Math.round(row.rate * 100), row ? `total_minor=${row.total_minor} rate_minor=${row.rate_minor}` : 'no row');

// The duration bounds this listing declares still refuse a request outside them: the fix above must not
// have moved the validation.
const tooLong = await post(`/api/listings/${id}/rent-requests`, { periods: 13, start_date: tomorrow }, renter);
ok('a request above rent_max is still refused', tooLong.s === 400 && tooLong.j.error === 'above max', JSON.stringify(tooLong.j).slice(0, 120));

gate.report();
if (gate.state.failed) process.exit(1);
