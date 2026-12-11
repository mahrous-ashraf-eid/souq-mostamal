// Money is the one place a wrong number costs a person real pounds, so this file
// states the unit and the conversions as exact numbers and reads them back through
// the API.
//
// It exists because of a measurement, not a feeling: with MINOR_PER_EGP changed from
// 100 to 1000 — a 10x error that makes every price on the site wrong — the suite
// printed "ALL SCRIPTS PASSED". The tests around money accepted failure instead of
// asserting it. This one does not: change the multiplier and it goes red.
//
//   node test/with-server.cjs tests/money-unit.test.mjs
import { MINOR_PER_EGP, toMinor, fromMinor, isWholePaisa, formatEGP, parseEGPInput } from '../server/money.js';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/money-unit.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
// Converted to the suite's assertion helper. This file printed its lines and a hand-typed SUMMARY line,
// and the harness gives a line-printing entry a stated count of zero, so its floor could never be measured.
// Through the helper the printed lines and the count come from the same call.
import gate from '../test/helpers/assert.cjs';
const ok = (n, c, x = '') => gate.assertion(n, c, x === undefined ? '' : String(x).slice(0, 200));

// ---------------------------------------------------------------- the unit itself
// One pound is one hundred piastres. Stated, because everything below leans on it.
ok('the unit is 100 piastres to the pound', MINOR_PER_EGP === 100, MINOR_PER_EGP);

ok('250 pounds is 25000 piastres', toMinor(250) === 25000, toMinor(250));
ok('1 pound is 100 piastres', toMinor(1) === 100, toMinor(1));
ok('0 pounds is 0 piastres', toMinor(0) === 0, toMinor(0));
ok('a half pound is 50 piastres', toMinor(0.5) === 50, toMinor(0.5));
ok('25000 piastres is 250 pounds', fromMinor(25000) === 250, fromMinor(25000));
ok('1 piastre is 0.01 pounds', Math.abs(fromMinor(1) - 0.01) < 1e-9, fromMinor(1));

// round trip: what goes in comes back unchanged, at the sizes people actually use
for (const egp of [1, 25, 250, 999, 1500, 8500, 385000, 1250000]) {
  ok(`round trip ${egp} pounds`, fromMinor(toMinor(egp)) === egp, `${egp} -> ${toMinor(egp)} -> ${fromMinor(toMinor(egp))}`);
}

// a piastre is the smallest unit there is: anything smaller is not money
ok('a whole piastre is whole', isWholePaisa(25000) === true, isWholePaisa(25000));
ok('a third of a piastre is not', isWholePaisa(25000.333) === false, isWholePaisa(25000.333));

// what a person reads
ok('25000 piastres reads 250 EGP', formatEGP(25000) === '250 ج.م', formatEGP(25000));
ok('123450 piastres reads 1,234.50 EGP', formatEGP(123450) === '1,234.50 ج.م', formatEGP(123450));
ok('the digits are Latin, not Arabic-Indic', /[0-9]/.test(formatEGP(25000)) && !/[\u0660-\u0669]/.test(formatEGP(25000)), formatEGP(25000));

// what a person types
ok('"250" is 25000 piastres', parseEGPInput('250') === 25000, parseEGPInput('250'));
ok('"1,250" is 125000 piastres', parseEGPInput('1,250') === 125000, parseEGPInput('1,250'));
ok('Arabic-Indic "١٢٥٠" is 125000 piastres', parseEGPInput('١٢٥٠') === 125000, parseEGPInput('١٢٥٠'));
ok('an empty field is null, not zero', parseEGPInput('') === null, parseEGPInput(''));

// ---------------------------------------------------------------- through the API
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const phone = () => '0159' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => { const p = phone(); const code = (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code; return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code })).j; };

const meta = (await call('/api/meta')).j;
const cat = meta.categories.find((c) => !c.rent_allowed)?.id ?? meta.categories[0].id;
const seller = await reg('بائع الفلوس');
ok('a seller registered with a token', !!seller?.token, JSON.stringify(seller).slice(0, 120));

const made = await call('/api/listings', 'POST', { title: 'موبايل بسعر مقاس', category_id: cat, condition: 'جيد', governorate: 'القاهرة', city: 'المنصورة', price: 250, listing_type: 'sale' }, seller.token);
ok('a listing at 250 pounds is created', made.s === 201, `${made.s} ${JSON.stringify(made.j).slice(0, 160)}`);

const back = await call(`/api/listings/${made.j?.id}`);
ok('the price comes back as exactly 250', Number(back.j?.price) === 250, JSON.stringify(back.j?.price));
ok('the price does not drift into 250.0000001', String(back.j?.price) === '250', String(back.j?.price));

// the same number the rest of the app prints, from the same unit
ok('the API price and the formatter agree', back.j?.price === fromMinor(toMinor(250)), `${back.j?.price} vs ${fromMinor(toMinor(250))}`);

// and it is findable at that price, which is how a buyer sees the number at all
const feed = await call(`/api/listings?q=${encodeURIComponent('موبايل بسعر مقاس')}`);
const seen = (feed.j?.listings || []).find((l) => l.id === made.j?.id);
ok('the listing shows up in the feed with the same price', !!seen && Number(seen.price) === 250, JSON.stringify(seen?.price));

console.log(`money-unit: ${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
if (fail) process.exit(1);
