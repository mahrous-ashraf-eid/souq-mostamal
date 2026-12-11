// The price-type review queue: a listing that switches between a real price and a symbolic one waits
// for an admin, and the admin can see what it was and send it back.
//   node test/with-server.cjs tests/type-change-review.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/type-change-review.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const phone = () => '0157' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code;
const reg = async (name) => { const p = phone(); return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code: await codeFor(p) })).j; };

const meta = (await call('/api/meta')).j;
const cat = meta.categories[0].id;
const seller = await reg('بايع');
const admin = (await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;

const listing = await call('/api/listings', 'POST', { title: 'تلاجة للبيع', price: 3000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
ok('a normal listing is created', listing.s === 201, JSON.stringify(listing.j).slice(0, 120));

// a non-admin cannot read the queue
const denied = await call('/api/admin/type-changes', 'GET', null, seller.token);
ok('a seller cannot open the queue', denied.s === 403, denied.s);

const flip = await call(`/api/listings/${listing.j.id}`, 'PUT', { listing_type: 'donate', price: 40 }, seller.token);
ok('the switch waits for review', flip.s === 202 && flip.j?.review === true, JSON.stringify(flip.j));

const queue = await call('/api/admin/type-changes', 'GET', null, admin);
const row = (queue.j.changes || []).find((c) => Number(c.listing_id) === Number(listing.j.id));
ok('it shows up in the queue', !!row, JSON.stringify(queue.j).slice(0, 200));
ok('the queue says which way it was going', row?.from === 'sale' && row?.to === 'donate', JSON.stringify(row));
ok('the queue names the seller', !!row?.seller?.id, JSON.stringify(row?.seller));

// refusing puts it back the way it was
const reject = await call(`/api/admin/listings/${listing.j.id}/type-decision`, 'POST', { approve: false }, admin);
ok('the admin can refuse the switch', reject.s === 200 && reject.j?.approved === false && reject.j?.listing_type === 'sale', JSON.stringify(reject.j));
const back = await call(`/api/listings/${listing.j.id}`, 'GET', null, seller.token);
ok('the listing is visible again as a normal price', back.j?.status === 'active' && back.j?.listing_type === 'sale', JSON.stringify(back.j?.status));

// and approving keeps the switch
const flip2 = await call(`/api/listings/${listing.j.id}`, 'PUT', { listing_type: 'donate', price: 40 }, seller.token);
ok('a second switch waits again', flip2.s === 202, flip2.s);
const approve = await call(`/api/admin/listings/${listing.j.id}/type-decision`, 'POST', { approve: true }, admin);
ok('the admin can approve it', approve.s === 200 && approve.j?.approved === true && approve.j?.listing_type === 'donate', JSON.stringify(approve.j));
const now = await call(`/api/listings/${listing.j.id}`, 'GET', null, seller.token);
ok('the approved listing is live as symbolic', now.j?.status === 'active' && now.j?.listing_type === 'donate', JSON.stringify(now.j?.listing_type));
const queue2 = await call('/api/admin/type-changes', 'GET', null, admin);
ok('the queue is empty afterwards', !(queue2.j.changes || []).some((c) => Number(c.listing_id) === Number(listing.j.id)), JSON.stringify(queue2.j.count));
const again = await call(`/api/admin/listings/${listing.j.id}/type-decision`, 'POST', { approve: true }, admin);
ok('a decided listing cannot be decided twice', again.s === 409, again.s);

// the decision is in the audit trail
const audit = await call('/api/admin/audit', 'GET', null, admin);
const decided = (audit.j.log || []).filter((r) => r.action === 'listing_type_decision' && Number(r.target_id) === Number(listing.j.id));
ok('both decisions are in the audit log', decided.length >= 2, decided.length);

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
