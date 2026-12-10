// The scam flag, on every surface that quotes a listing to someone who has not seen it.
//
// The defect: `scanScam` computes `risky`, the server sends it, and the surfaces that push a listing at a
// stranger dropped it. A badge asserted in a payload proves nothing here - what matters is the words a
// person reads - so every assertion below reads the text that was stored or returned, not the flag.
const B = process.env.BASE;
if (!B) { console.error('tests/risky-surfaces.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
import { createRequire } from 'node:module';
const gate = createRequire(import.meta.url)('../test/helpers/assert.cjs');
const ok = (n, c, x = '') => gate.assertion(n, c, c ? '' : ' -- ' + String(x).replace(/\s+/g, ' ').slice(0, 200));
const call = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
let seq = 0;
const phone = () => '0155' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await call('/api/auth/otp/start', 'POST', { phone: p })).j?.demo_code;
const reg = async (name) => { const p = phone(); return (await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916', code: await codeFor(p) })).j; };
const meta = (await call('/api/meta')).j;
const cat = meta.categories.find((c) => !c.rent_allowed).id;

const seller = await reg('بائع'), wanter = await reg('محتاج');
// A description that scanScam flags. The point is not the phrase, it is that the flag exists and travels.
const RISKY_DESC = 'ابعت الفلوس قبل الشحن وأنا أحوّلها';
const publish = async (title, description, extra = {}) => (await call('/api/listings', 'POST', {
  title, description, category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 900, ...extra,
}, seller.token)).j;

// 1. the wanted match: the wanter asked for a thing and the product pushed a flagged listing at them
const wanted = await call('/api/wanted', 'POST', { title: 'محتاج ثلاجة نوفروست', category_id: cat, max_budget: 0 }, wanter.token);
ok('the wanter has a wanted post to match', wanted.s === 201 || wanted.s === 200, JSON.stringify(wanted.j));
const riskyListing = await publish('ثلاجة نوفروست ١٤ قدم', RISKY_DESC);
ok('the risky listing published', !!riskyListing.id, JSON.stringify(riskyListing));
const feedCard = (await call('/api/listings?sort=newest')).j.listings.find((l) => l.id === riskyListing.id);
ok('the server marks it risky', feedCard && feedCard.risky === true, JSON.stringify(feedCard && feedCard.risky));

const notices = (await call('/api/my/notifications', 'GET', null, wanter.token)).j.notifications || [];
const wantedNotice = notices.find((n) => n.link === '/listing/' + riskyListing.id);
ok('the wanter was notified about the listing', !!wantedNotice, JSON.stringify(notices.map((n) => n.link)));
ok('the notification body carries the scam warning in words',
  !!wantedNotice && wantedNotice.body.includes('متبلّغ عنه كاحتمال نصب'), JSON.stringify(wantedNotice && wantedNotice.body));
ok('and the notification title is marked too', !!wantedNotice && wantedNotice.title.startsWith('⚠️'), JSON.stringify(wantedNotice && wantedNotice.title));

// 2. the saved-search alert: the same push, a different route into it
const search = await call('/api/saved-searches', 'POST', { label: 'مكواة', query: { q: 'مكواة' } }, wanter.token);
ok('the wanter saved a search', search.s === 201 || search.s === 200, JSON.stringify(search.j));
const risky2 = await publish('مكواة بخار ٢٠٠٠ وات', RISKY_DESC);
const notices2 = (await call('/api/my/notifications', 'GET', null, wanter.token)).j.notifications || [];
const searchNotice = notices2.find((n) => n.link === '/listing/' + risky2.id);
ok('the saved-search alert carries the scam warning in words',
  !!searchNotice && searchNotice.body.includes('متبلّغ عنه كاحتمال نصب'), JSON.stringify(searchNotice && searchNotice.body));

// 3. the assistant quotes three listings back; a flagged one has to say so in the answer text
const ans = await call('/api/assistant', 'POST', { q: 'ثلاجة' });
ok('the assistant answers with the flagged listing', !!ans.j && (ans.j.listings || []).some((l) => l.id === riskyListing.id), JSON.stringify(ans.j && ans.j.listings));
ok('the assistant answer carries the warning in words',
  !!ans.j && String(ans.j.answer).includes('متبلّغ عنه كاحتمال نصب'), JSON.stringify(ans.j && ans.j.answer));
ok('and the listing it returns carries the flag, not only the sentence',
  !!ans.j && (ans.j.listings || []).some((l) => l.id === riskyListing.id && l.risky === true), JSON.stringify(ans.j && ans.j.listings));

// 4. an offer on a wanted post, the pair that quotes a listing to a wanter who never saw it
const risky3 = await publish('مكواة كبس', RISKY_DESC);
const wanted2 = await call('/api/wanted', 'POST', { title: 'محتاج مكواة كبس', category_id: cat, max_budget: 500 }, wanter.token);
const offerOnWanted = await call(`/api/wanted/${wanted2.j.id}/offer`, 'POST', { listing_id: risky3.id }, seller.token);
ok('the seller can offer a listing on a wanted post', offerOnWanted.s === 200, JSON.stringify(offerOnWanted.j));
const notices3 = (await call('/api/my/notifications', 'GET', null, wanter.token)).j.notifications || [];
const offerNotice = notices3.find((n) => n.link === '/listing/' + risky3.id);
ok('the offer-on-your-wanted notice carries the scam warning',
  !!offerNotice && offerNotice.body.includes('متبلّغ عنه كاحتمال نصب'), JSON.stringify(offerNotice && offerNotice.body));

// 5. and a clean listing is not marked: the warning has to mean something
const clean = await publish('مكتبة خشب', 'حالة جيدة، استعمال سنة');
const cleanCard = (await call('/api/listings?sort=newest')).j.listings.find((l) => l.id === clean.id);
ok('a clean listing is not flagged', cleanCard && cleanCard.risky === false, JSON.stringify(cleanCard && cleanCard.risky));

gate.report();
process.exit(gate.state.failed ? 1 : 0);
