// P0 hardening checks (security fixes, no UI). Run with the server up:

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };

//   BASE=http://localhost:3700 node tests/p0-hardening.test.mjs
// or through the harness: node test/with-server.cjs tests/p0-hardening.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/p0-hardening.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let seq = 0;
const phone = () => '0152' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => { const p = phone(); return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code: await codeFor(p) })).j; };

const meta = (await call('/api/meta')).j; const cat = meta.categories[0].id;
const seller = await reg('بائع اختبار'), buyer = await reg('مشتري اختبار'), stranger = await reg('دخيل اختبار');
const listing = (await call('/api/listings', 'POST', { title: 'جهاز للاختبار', price: 2000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token)).j.id;
ok('listing created', !!listing, listing);

// 1) a chat thread is not a deal: it must not unlock a rating
await call(`/api/listings/${listing}/chat`, 'POST', null, stranger.token);
const r1 = await call('/api/ratings', 'POST', { ratee_id: seller.user.id, listing_id: listing, stars: 1, comment: 'تقييم من غير صفقة' }, stranger.token);
ok('chat-only rating refused 403', r1.s === 403, r1.s);
const d1 = await call(`/api/listings/${listing}`, 'GET', null, stranger.token);
ok('can_rate false after chat only', d1.j.can_rate === false, JSON.stringify(d1.j.can_rate));

// 2) a closed deal (accepted offer) does unlock it
const off = await call(`/api/listings/${listing}/offers`, 'POST', { amount: 1800 }, buyer.token);
ok('offer created', off.s === 201, off.s);
const acc = await call(`/api/offers/${off.j.id}/respond`, 'POST', { action: 'accept' }, seller.token);
ok('offer accepted', acc.s === 200, acc.s);
const r2 = await call('/api/ratings', 'POST', { ratee_id: seller.user.id, listing_id: listing, stars: 5, comment: 'صفقة حقيقية' }, buyer.token);
ok('rating after a closed deal 201', r2.s === 201, JSON.stringify(r2.j));

// 3) verification never claims delivery when no SMS provider is configured
const v = await call('/api/me/verify/start', 'POST', null, seller.token);
ok('verify/start reports delivered=false with no provider', v.j && v.j.delivered === false, JSON.stringify(v.j));

// 4) an oversized search query is refused instead of tokenised
const longQ = await call('/api/listings?q=' + encodeURIComponent('ا'.repeat(80)));
ok('long q refused 400', longQ.s === 400, longQ.s);

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
