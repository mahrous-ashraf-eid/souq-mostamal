// Symbolic-price flow, confirmed handover, and the publish ban ladder.

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };

//   node test/with-server.cjs tests/symbolic-handover.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/symbolic-handover.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let seq = 0;
const phone = () => '0153' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => { const p = phone(); return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code: await codeFor(p) })).j; };
const meta = (await call('/api/meta')).j; const cat = meta.categories[0].id;

const donor = await reg('متبرع'), taker = await reg('مستلم'), other = await reg('طرف تالت');
// a symbolic listing needs a verified phone (SOUQ_DONATE_MIN_AGE_DAYS is 0 under the harness)
const vs = await call('/api/me/verify/start', 'POST', null, donor.token);
const vc = await call('/api/me/verify/confirm', 'POST', { code: vs.j?.demo_code }, donor.token);
ok('donor phone verified', vc.j?.verified === true, JSON.stringify(vc.j));
const admin = (await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;
ok('admin login for the ladder checks', !!admin);

const donate = async (title) => (await call('/api/listings', 'POST', { title, price: 50, listing_type: 'donate', category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, donor.token)).j.id;
const L1 = await donate('كرسي بسعر رمزي');
ok('donation listing created', !!L1, L1);

// 1) the question exists as soon as the chat opens
const chat = await call(`/api/listings/${L1}/chat`, 'POST', null, taker.token);
const cid = chat.j.conversation_id;
const t1 = await call(`/api/conversations/${cid}/messages`, 'GET', null, taker.token);
ok('symbolic question asked on first message', !!(t1.j.symbolic && t1.j.symbolic.asked_at), JSON.stringify(t1.j.symbolic));
ok('no answer recorded yet', t1.j.symbolic.answer === '');

// 2) only the buyer answers
const wrongWho = await call(`/api/conversations/${cid}/symbolic`, 'POST', { answer: 'yes' }, donor.token);
ok('donor cannot answer the question', wrongWho.s === 403, wrongWho.s);

// 3) "no" pulls the listing out of the section immediately
const no = await call(`/api/conversations/${cid}/symbolic`, 'POST', { answer: 'no' }, taker.token);
ok('buyer answer recorded', no.s === 200 && no.j.answer === 'no', JSON.stringify(no.j));
const again = await call(`/api/conversations/${cid}/symbolic`, 'POST', { answer: 'yes' }, taker.token);
ok('second answer refused', again.s === 409, again.s);
const hidden = await call(`/api/listings/${L1}`);
ok('listing left the section after a "no"', hidden.s === 404, hidden.s);

// 4) "yes" keeps it, then the handover needs the buyer's confirmation to count
const L2 = await donate('طقم أكواب بسعر رمزي');
const chat2 = await call(`/api/listings/${L2}/chat`, 'POST', null, taker.token);
const cid2 = chat2.j.conversation_id;
ok('yes accepted', (await call(`/api/conversations/${cid2}/symbolic`, 'POST', { answer: 'yes' }, taker.token)).s === 200);
const deals = async (u) => (await call('/api/me', 'GET', null, u.token)).j.deals_completed;
const analytics = async (u) => (await call('/api/my/analytics', 'GET', null, u.token)).j;
const d0 = await deals(donor);
const sold = await call(`/api/listings/${L2}/sold`, 'POST', { buyer_id: taker.user.id }, donor.token);
ok('donor records the handover', sold.s === 200 && !!sold.j.handover_offer_id, JSON.stringify(sold.j));
ok('handover alone does not count a deal', (await deals(donor)) === d0, `${d0} -> ${await deals(donor)}`);
// What the money surface says before the buyer confirms: the row `/sold` wrote counts the sale and reports
// its price as unknown. This is the state the defect froze - nothing ever moved it on from here.
const an0 = await analytics(donor);
const notBuyer = await call(`/api/offers/${sold.j.handover_offer_id}/confirm`, 'POST', {}, other.token);
ok('stranger cannot confirm', notBuyer.s === 403, notBuyer.s);
const conf = await call(`/api/offers/${sold.j.handover_offer_id}/confirm`, 'POST', {}, taker.token);
ok('buyer confirms receipt', conf.s === 200, JSON.stringify(conf.j));
const conf2 = await call(`/api/offers/${sold.j.handover_offer_id}/confirm`, 'POST', {}, taker.token);
ok('second confirmation refused', conf2.s === 409, conf2.s);
ok('confirmed deal counts once for the donor', (await deals(donor)) === d0 + 1, `${d0} -> ${await deals(donor)}`);
ok('confirmed deal counts once for the buyer', (await deals(taker)) >= 1);
// The path above is the one that produced an unpriced sale forever: `/sold` wrote the row with a NULL price
// and the confirm route's write was `DO NOTHING`, so the sale stayed 'unrecorded' while its agreed amount sat
// in `offers`. Assert the money surface, not the deal counter - the counter was all this test ever read.
const an1 = await analytics(donor);
ok('the confirmation records the price on the sale it confirms',
  an1.revenue.sold_priced_count === an0.revenue.sold_priced_count + 1,
  JSON.stringify({ before: an0.revenue, after: an1.revenue }));
// The same row, one bucket over: it leaves the unknown count and joins the priced one, so the unknown
// count has to fall by exactly one. Asserting it "did not grow" would pass on a row that was never touched.
ok('and the sale moves out of the unknown-price count',
  an1.revenue.sold_unknown_price === an0.revenue.sold_unknown_price - 1,
  JSON.stringify({ before: an0.revenue.sold_unknown_price, after: an1.revenue.sold_unknown_price }));

// 5) the publish ban ladder, driven by confirmed reports
const report = async (listingId, why) => (await call('/api/reports', 'POST', { listing_id: listingId, reason: why || 'السعر مش رمزي' }, taker.token)).j.id;
const offending = [];
for (let i = 0; i < 4; i++) offending.push(await donate('إعلان مخالف ' + i));
const steps = [];
for (const L of offending) {
  const rid = await report(L);
  const res = await call(`/api/admin/reports/${rid}/resolve`, 'POST', { status: 'resolved', violation: true }, admin);
  steps.push(res.j.violation && res.j.violation.action);
}
ok('ladder: warning, 7 days, 30 days, permanent', JSON.stringify(steps) === JSON.stringify(['warning', 'ban_7_days', 'ban_30_days', 'permanent']), JSON.stringify(steps));
const blocked = await call('/api/listings', 'POST', { title: 'إعلان بعد الحظر', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, donor.token);
ok('banned account cannot publish', blocked.s === 403, blocked.s);
const stillReads = await call('/api/listings?q=', 'GET', null, donor.token);
ok('banned account can still read', stillReads.s === 200, stillReads.s);

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
