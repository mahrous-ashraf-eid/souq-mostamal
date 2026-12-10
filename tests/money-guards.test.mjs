// Money columns: the API refuses a negative number with a 400 before the database is touched, and
// the DB CHECK from migration 10 is the backstop for anything that writes around the API.
//   node test/with-server.cjs tests/money-guards.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/money-guards.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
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
const cat = meta.categories.find((c) => c.rent_allowed).id; // rent is only allowed on vehicles/property/services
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

// A fraction of a piastre cannot be stored, so it is refused at the door - on the listing price and on a
// buyer's offer alike. 250.5 is fine (25050 piastres); 250.004 is not a money value this app can hold.
const subPaisa = await call('/api/listings', 'POST', { ...base, price: 4000.004, rent_min: 3500, rent_max: 5000 }, seller.token);
ok('a listing price with a fraction of a piastre is refused', subPaisa.s === 400 && JSON.stringify(subPaisa.j).includes('price'), `${subPaisa.s} ${JSON.stringify(subPaisa.j)}`);
const halfPound = await call('/api/listings', 'POST', { ...base, price: 4000.5, rent_min: 3500, rent_max: 5000 }, seller.token);
ok('a price of 4000.5 (whole piastres) is still accepted', halfPound.s === 201, `${halfPound.s} ${JSON.stringify(halfPound.j).slice(0, 120)}`);

// The deposit and the wanted-post budget are money values too, and both took a fraction of a piastre
// until now: rent_deposit checked only isNaN and >= 0, max_budget was written with no check at all.
const subPaisaDeposit = await call('/api/listings', 'POST', { ...base, price: 4000, rent_min: 3500, rent_max: 5000, rent_deposit: 250.004 }, seller.token);
ok('a deposit with a fraction of a piastre is refused', subPaisaDeposit.s === 400 && JSON.stringify(subPaisaDeposit.j).includes('rent_deposit'), `${subPaisaDeposit.s} ${JSON.stringify(subPaisaDeposit.j)}`);
const halfDeposit = await call('/api/listings', 'POST', { ...base, price: 4000, rent_min: 3500, rent_max: 5000, rent_deposit: 250.5 }, seller.token);
ok('a deposit of 250.5 (whole piastres) is still accepted', halfDeposit.s === 201, `${halfDeposit.s} ${JSON.stringify(halfDeposit.j).slice(0, 100)}`);
const badBudget = await call('/api/wanted', 'POST', { title: 'باحث عن لابتوب', category_id: cat, max_budget: 250.004 }, seller.token);
ok('a wanted-post budget with a fraction of a piastre is refused', badBudget.s === 400 && JSON.stringify(badBudget.j).includes('max_budget'), `${badBudget.s} ${JSON.stringify(badBudget.j)}`);
const goodBudget = await call('/api/wanted', 'POST', { title: 'باحث عن لابتوب', category_id: cat, max_budget: 2500.5 }, seller.token);
ok('a budget of 2500.5 is still accepted', goodBudget.s === 201, `${goodBudget.s} ${JSON.stringify(goodBudget.j).slice(0, 100)}`);

// a zero deposit is legal (no deposit asked)
const zero = await call('/api/listings', 'POST', { ...base, price: 3000, rent_min: 3000, rent_max: 3000, rent_deposit: 0 }, seller.token);
ok('a zero deposit is accepted', zero.s === 201, zero.s);

// updating an existing listing is guarded the same way
const upd = await call(`/api/listings/${good.j.id}`, 'PUT', { rent_deposit: -500 }, seller.token);
ok('the update path refuses a negative deposit too', upd.s === 400, `${upd.s} ${JSON.stringify(upd.j)}`);

// the same rule on the buyer's side: an offer is a money value too
const buyer = await reg('مشتري');
const catSell = meta.categories.find((c) => !c.rent_allowed)?.id ?? cat;
const forSale = await call('/api/listings', 'POST', { title: 'لابتوب مستعمل', category_id: catSell, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 9000 }, seller.token);
ok('a sale listing is created for the offer cases', forSale.s === 201, `${forSale.s} ${JSON.stringify(forSale.j).slice(0, 120)}`);
const plain = await call(`/api/listings/${forSale.j.id}/offers`, 'POST', { amount: 3800.5 }, buyer.token);
ok('an offer of 3800.5 is accepted', plain.s === 201 || plain.s === 200, `${plain.s} ${JSON.stringify(plain.j).slice(0, 120)}`);
const badOffer = await call(`/api/listings/${forSale.j.id}/offers`, 'POST', { amount: 3800.004 }, buyer.token);
ok('an offer with a fraction of a piastre is refused', badOffer.s === 400, `${badOffer.s} ${JSON.stringify(badOffer.j)}`);

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
