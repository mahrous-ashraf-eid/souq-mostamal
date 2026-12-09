// Money columns: the API refuses a negative number with a 400 before the database is touched, and
// the DB CHECK from migration 10 is the backstop for anything that writes around the API.
//   node test/with-server.cjs tests/money-guards.test.mjs
const B = process.env.BASE || 'http://localhost:3700';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const phone = () => '0158' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => { const p = phone(); const code = (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code; return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code })).j; };

const meta = (await call('/api/meta')).j;
const cat = meta.categories[0].id;
const seller = await reg('مؤجر');
const base = { title: 'شقة للإيجار', category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'rent', rent_period: 'month' };

const negDeposit = await call('/api/listings', 'POST', { ...base, price: 4000, rent_min: 3500, rent_max: 5000, rent_deposit: -1 }, seller.token);
ok('a negative deposit is a 400, not a 500', negDeposit.s === 400, negDeposit.s);
ok('the error names the field', JSON.stringify(negDeposit.j).includes('rent_deposit'), JSON.stringify(negDeposit.j));

const badRange = await call('/api/listings', 'POST', { ...base, price: 4000, rent_min: 5000, rent_max: 3000 }, seller.token);
ok('a backwards rent range is refused', badRange.s === 400 && JSON.stringify(badRange.j).includes('rent_max'), JSON.stringify(badRange.j));

const negPrice = await call('/api/listings', 'POST', { ...base, price: -5 }, seller.token);
ok('a negative price is refused', negPrice.s === 400 && JSON.stringify(negPrice.j).includes('price'), JSON.stringify(negPrice.j));

const good = await call('/api/listings', 'POST', { ...base, price: 4000, rent_min: 3500, rent_max: 5000, rent_deposit: 2000 }, seller.token);
ok('a legal rental with a deposit still goes in', good.s === 201, JSON.stringify(good.j).slice(0, 120));
const shown = await call(`/api/listings/${good.j.id}`);
ok('the deposit is stored as given', Number(shown.j?.rent_deposit) === 2000, JSON.stringify(shown.j?.rent_deposit));

// a zero deposit is legal (no deposit asked)
const zero = await call('/api/listings', 'POST', { ...base, price: 3000, rent_min: 3000, rent_max: 3000, rent_deposit: 0 }, seller.token);
ok('a zero deposit is accepted', zero.s === 201, zero.s);

// updating an existing listing is guarded the same way
const upd = await call(`/api/listings/${good.j.id}`, 'PUT', { rent_deposit: -500 }, seller.token);
ok('the update path refuses a negative deposit too', upd.s === 400, `${upd.s} ${JSON.stringify(upd.j)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
