// The six ways a symbolic-price listing gets abused, each with the protection and the proof.
//   node test/with-server.cjs tests/symbolic-abuse.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/symbolic-abuse.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const phone = () => '0154' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code;
const reg = async (name) => { const p = phone(); return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code: await codeFor(p) })).j; };
const verify = async (u) => { const s = await call('/api/me/verify/start', 'POST', null, u.token); return call('/api/me/verify/confirm', 'POST', { code: s.j?.demo_code }, u.token); };

const meta = (await call('/api/meta')).j;
const cat = meta.categories[0].id;
const seller = await reg('بائع');
const okVerify = await verify(seller);
ok('the seller is verified', okVerify.j?.verified === true, JSON.stringify(okVerify.j));

// ---------- 5) an unverified account cannot post a symbolic listing ----------
const unverified = await reg('غير موثّق');
const noVerify = await call('/api/listings', 'POST', { title: 'كرسي بسعر رمزي', price: 30, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, unverified.token);
ok('an unverified phone cannot post a symbolic listing', noVerify.s === 403 && noVerify.j?.field === 'verified', JSON.stringify(noVerify.j));

// ---------- 1) a symbolic price above the market ceiling is refused ----------
// five priced listings make a market in this category: median 600, so the symbolic ceiling is 60
for (let i = 0; i < 5; i++) await call('/api/listings', 'POST', { title: `موبايل ${i}`, price: 600, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
const over = await call('/api/listings', 'POST', { title: 'موبايل بسعر رمزي', price: 70, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
ok('a symbolic price above 10% of the category median is refused', over.s === 400 && over.j?.field === 'donate_price' && over.j?.max <= 100, JSON.stringify(over.j));
const under = await call('/api/listings', 'POST', { title: 'موبايل بسعر رمزي', price: 55, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
ok('a symbolic price under the ceiling is accepted', under.s === 201, JSON.stringify(under.j));
const overCap = await call('/api/listings', 'POST', { title: 'سعر فوق السقف المطلق', price: 100, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
ok('100 EGP or more is never a symbolic price', overCap.s === 400, JSON.stringify(overCap.j));

// ---------- 2) a symbolic listing cannot be promoted ----------
const boost = await call(`/api/listings/${under.j.id}/feature`, 'POST', null, seller.token);
ok('boost on a symbolic listing is refused by the API', boost.s === 400 && /promoted/.test(boost.j?.error || ''), JSON.stringify(boost.j));
const stillPlain = await call(`/api/listings/${under.j.id}`);
ok('the refused boost changed nothing', stillPlain.j?.featured === false);

// ---------- 3) symbolic listings stay out of the general market view ----------
const feed = await call('/api/listings');
ok('the main feed carries no symbolic listing', feed.j.listings.every((l) => l.listing_type !== 'donate'), JSON.stringify(feed.j.listings.filter((l) => l.listing_type === 'donate').slice(0, 2)));
const featured = await call('/api/listings?featured=1');
ok('the featured strip carries no symbolic listing', featured.j.listings.every((l) => l.listing_type !== 'donate'));
const symbolic = await call('/api/listings?type=donate');
ok('asking for them explicitly still works', symbolic.j.listings.length >= 1 && symbolic.j.listings.every((l) => l.listing_type === 'donate'));

// ---------- 5b) the per-user cap ----------
const cap = Number(meta.donate_active_cap || 3);
let made = 1; // the accepted one above
for (let i = made; i < cap; i++) {
  const r = await call('/api/listings', 'POST', { title: `إعلان رمزي ${i}`, price: 20, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
  if (r.s === 201) made++;
}
const beyond = await call('/api/listings', 'POST', { title: 'إعلان رمزي زيادة', price: 20, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
ok('the per-user symbolic cap holds', beyond.s === 429 && beyond.j?.field === 'symbolic_cap', JSON.stringify(beyond.j));

// ---------- 6) switching a live listing to a symbolic price goes back to review ----------
const plain = await call('/api/listings', 'POST', { title: 'تلاجة', price: 3000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token);
const flip = await call(`/api/listings/${plain.j.id}`, 'PUT', { listing_type: 'donate', price: 40 }, seller.token);
ok('a live listing does not switch price type in public', flip.s === 202 && flip.j?.review === true && flip.j?.status === 'pending', JSON.stringify(flip.j));
const afterFlip = await call(`/api/listings/${plain.j.id}`);
ok('the listing is out of view while it waits', afterFlip.s === 404 || afterFlip.j?.status === 'pending', JSON.stringify(afterFlip.j?.status));

// ---------- 5c) the account-age rule, driven from the admin setting on this same server ----------
const admin = (await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;
ok('admin login for the policy check', !!admin, admin);
const setAge = await call('/api/admin/settings', 'POST', { donate_min_age_days: 3 }, admin);
ok('an admin can set the minimum account age', setAge.s === 200, JSON.stringify(setAge.j));
const fresh = await reg('حساب جديد');
const freshVerified = await verify(fresh);
ok('the new account is verified', freshVerified.j?.verified === true);
const symbolicBody = { title: 'كرسي بسعر رمزي', price: 20, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' };
const tooNew = await call('/api/listings', 'POST', symbolicBody, fresh.token);
ok('an account younger than the minimum age is refused', tooNew.s === 403 && tooNew.j?.field === 'account_age' && tooNew.j?.days_left >= 1, JSON.stringify(tooNew.j));
ok('the refusal says how long is left', /too new/.test(tooNew.j?.error || ''), tooNew.j?.error);
await call('/api/admin/settings', 'POST', { donate_min_age_days: 0 }, admin);
const oldEnough = await call('/api/listings', 'POST', symbolicBody, fresh.token);
ok('the same account posts once the policy allows it', oldEnough.s === 201, JSON.stringify(oldEnough.j));
const back = await call('/api/admin/settings', 'POST', { donate_min_age_days: -1 }, admin);
ok('a nonsense age is refused', back.s === 400, back.s);

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
