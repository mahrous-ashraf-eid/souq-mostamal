// The chain the marketplace lives or dies on, as one run:
//   a seller registers -> publishes -> a DIFFERENT user finds it in search -> messages -> they agree.
//
// Why it is separate from the other suites: every other test starts from seeded data or from a
// user the suite already knows. This one starts from nothing, and the search is done by a second,
// separate account with its own token. If a fresh listing does not reach search, the seller
// publishes into a void and no error is ever raised. That is the failure this test exists for.
//
//   node test/with-server.cjs tests/critical-chain.test.mjs
import crypto from 'node:crypto';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/critical-chain.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
// Converted to the suite's assertion helper. This file printed its lines AND a hand-typed SUMMARY line,
// and the harness gives a line-printing entry a stated count of zero, so its floor could never be measured:
// `assertions: 14` in suite.json measured 0 and went red for the wrong reason. Through the helper the
// printed lines and the count come from the same call.
import gate from '../test/helpers/assert.cjs';
const ok = (n, c, x = '') => gate.assertion(n, c, x);
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
let seq = 0;
const newPhone = () => '0119' + String((Date.now() + (seq++)) % 1e7).padStart(7, '0');
const register = async (name, governorate) => {
  const phone = newPhone();
  const code = (await call('/api/auth/otp/start', 'POST', { phone })).j?.demo_code;
  const r = await call('/api/auth/register', 'POST', { name, phone, pin: '482916', governorate, code });
  return { ...r.j, phone };
};

const meta = (await call('/api/meta')).j;
const cat = meta.categories[0].id;
const GOV_SELLER = 'القاهرة', GOV_OTHER = 'الجيزة';

// 1. a seller who did not exist a second ago ---------------------------------
const seller = await register('بائع السلسلة', GOV_SELLER);
ok('seller registered (fresh account, own token)', !!seller.token && !!seller.user?.id, JSON.stringify(seller).slice(0, 120));

// 2. publishes something nobody else could have in their catalogue ------------
const token = String(crypto.randomInt(100000, 999999));
const title = `مكنسة كهربائية تورنيدو ${token}`;
const created = await call('/api/listings', 'POST', {
  title, price: 1450, category_id: cat, condition: 'جيد', governorate: GOV_SELLER,
  description: `بيع مستعمل بحالة كويسة، رقم ${token}`,
}, seller.token);
const lid = created.j?.id;
ok('listing published by the seller', created.s === 201 && !!lid, `${created.s} ${JSON.stringify(created.j).slice(0, 160)}`);

// 3. a second person, separate account and separate token ---------------------
const buyer = await register('مشتري السلسلة', GOV_OTHER);
ok('buyer is a different account with a different token', !!buyer.token && buyer.token !== seller.token && buyer.user?.id !== seller.user?.id);

// 4. the buyer finds it in search, on the first page -------------------------
const found = await call(`/api/listings?q=${encodeURIComponent(token)}`, 'GET', null, buyer.token);
const hit = (found.j?.listings || []).find(l => l.id === lid);
ok('the fresh listing is in the buyer\'s search results', found.s === 200 && !!hit, `status ${found.s} count ${found.j?.count} ids ${(found.j?.listings || []).map(l => l.id).slice(0, 5)}`);
ok('it is on the first page of those results, not buried', !!hit && found.j.page === 1);

// 5. the governorate filter keeps it where it belongs ------------------------
const inGov = await call(`/api/listings?q=${encodeURIComponent(token)}&governorate=${encodeURIComponent(GOV_SELLER)}`, 'GET', null, buyer.token);
ok('searching the seller\'s governorate keeps it', (inGov.j?.listings || []).some(l => l.id === lid), `count ${inGov.j?.count}`);
const otherGov = await call(`/api/listings?q=${encodeURIComponent(token)}&governorate=${encodeURIComponent(GOV_OTHER)}`, 'GET', null, buyer.token);
ok('searching another governorate does not show it', !(otherGov.j?.listings || []).some(l => l.id === lid), `count ${otherGov.j?.count}`);

// 6. and the plain feed, where most buyers actually look ---------------------
const feed = await call('/api/listings', 'GET', null, buyer.token);
ok('the fresh listing is in the first page of the general feed', (feed.j?.listings || []).some(l => l.id === lid), `feed count ${feed.j?.count} page size ${(feed.j?.listings || []).length}`);

// 7. the buyer writes to the seller -----------------------------------------
const chat = await call(`/api/listings/${lid}/chat`, 'POST', {}, buyer.token);
const cid = chat.j?.conversation_id ?? chat.j?.id;
ok('buyer opens a chat on that listing', (chat.s === 200 || chat.s === 201) && !!cid, `${chat.s} ${JSON.stringify(chat.j).slice(0, 120)}`);
const msg = await call(`/api/conversations/${cid}/messages`, 'POST', { body: 'السلام عليكم، المكنسة لسه موجودة؟' }, buyer.token);
ok('the message is accepted', msg.s === 200 || msg.s === 201, `${msg.s}`);
const sellerInbox = await call('/api/conversations', 'GET', null, seller.token);
const thread = (sellerInbox.j?.conversations || []).find(c => c.id === cid);
ok('the seller sees the thread, unread', !!thread && thread.unread >= 1, JSON.stringify(thread || {}).slice(0, 140));

// 8. they agree -------------------------------------------------------------
const offer = await call(`/api/listings/${lid}/offers`, 'POST', { amount: 1350 }, buyer.token);
const oid = offer.j?.id ?? offer.j?.offer_id;
ok('buyer makes an offer', (offer.s === 200 || offer.s === 201) && !!oid, `${offer.s} ${JSON.stringify(offer.j).slice(0, 120)}`);
const accept = await call(`/api/offers/${oid}/respond`, 'POST', { action: 'accept' }, seller.token);
ok('seller accepts', accept.s === 200 || accept.s === 201, `${accept.s} ${JSON.stringify(accept.j).slice(0, 140)}`);
const after = await call(`/api/listings/${lid}`, 'GET', null, buyer.token);
ok('the listing is sold and no longer open to offers', after.j?.status === 'sold', `status ${after.j?.status}`);

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(fail ? 1 : 0);
