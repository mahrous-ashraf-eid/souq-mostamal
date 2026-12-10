// An offer on a wanted post is a row, not a notification.
//
// The route used to accept the same ad on the same request as many times as it was called and write a notification
// each time. Nothing recorded the offer itself, so the person who asked could not accept or decline one, and the
// seller had no «عروضي». Migration 31 adds wanted_offers with one row per (request, ad); this file proves the route
// writes it, refuses a repeat with 409, sends no second notification, and that the board carries the caller's own
// offers back so the app can stop offering a button that would be refused.
//
// Runs on the shared harness: `node test/with-server.cjs tests/wanted-offers.test.mjs`
const B = process.env.BASE;
if (!B) { console.error('tests/wanted-offers.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const call = async (p, t, m = 'GET', b) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = null; }
  return { s: r.status, j, t: tx };
};
const codeFor = async (phone) => (await call('/api/auth/otp/start', null, 'POST', { phone })).j.demo_code;
const signIn = async (phone, name) => {
  const r = await call('/api/auth/otp/confirm', null, 'POST', { phone, code: await codeFor(phone) });
  if (!r.j?.user?.name) await call('/api/me', r.j.token, 'PUT', { name });
  return r.j.token;
};
const meta = (await call('/api/meta')).j;
const stamp = String(Date.now()).slice(-7);
const asker = await signIn('0131' + stamp, 'سائلة');
const seller = await signIn('0132' + stamp, 'بياع');
const stranger = await signIn('0133' + stamp, 'غريب');
ok('three accounts signed in', !!asker && !!seller && !!stranger);

const ad = async (title, price) => (await call('/api/listings', seller, 'POST', {
  title, price, category_id: meta.categories[0].id, condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  description: 'حالة جيدة.',
})).j.id;
const ad1 = await ad('تليفزيون ٣٢ بوصة', 2600);
const ad2 = await ad('شاشة ٢٤ بوصة', 1800);
const otherAd = await call('/api/listings', stranger, 'POST', {
  title: 'مروحة', price: 400, category_id: meta.categories[0].id, condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
});
ok('the seller has two ads', !!ad1 && !!ad2, JSON.stringify([ad1, ad2]));

const wanted = await call('/api/wanted', asker, 'POST', { title: 'مطلوب شاشة للشغل', category_id: meta.categories[0].id, max_budget: 3000 });
ok('the request was posted', wanted.s === 201, wanted.t);
const W = wanted.j.id;

const notes = async () => (await call('/api/my/notifications', asker)).j;
const before = await notes();
const count = (j) => (j.notifications || []).length;

// ---- the first offer is written ----
const first = await call(`/api/wanted/${W}/offer`, seller, 'POST', { listing_id: ad1 });
ok('the first offer is accepted', first.s === 200, `${first.s} ${first.t}`);
const afterFirst = await notes();
ok('and the person who asked hears about it once', count(afterFirst) === count(before) + 1, `${count(before)} -> ${count(afterFirst)}`);

// ---- the repeat is refused and stays silent ----
const repeat = await call(`/api/wanted/${W}/offer`, seller, 'POST', { listing_id: ad1 });
ok('the same ad on the same request is refused', repeat.s === 409, `${repeat.s} ${repeat.t}`);
ok('with a name for the reason', repeat.j?.error === 'already offered', repeat.t);
const afterRepeat = await notes();
ok('and no second notification is written', count(afterRepeat) === count(afterFirst), `${count(afterFirst)} -> ${count(afterRepeat)}`);

// ---- a different ad is a different offer ----
const second = await call(`/api/wanted/${W}/offer`, seller, 'POST', { listing_id: ad2 });
ok('a second ad on the same request is accepted', second.s === 200, `${second.s} ${second.t}`);
ok('and it is announced', count(await notes()) === count(before) + 2, String(count(await notes())));

// ---- the refusals that were already there still hold ----
const notMine = await call(`/api/wanted/${W}/offer`, seller, 'POST', { listing_id: otherAd.j.id });
ok('an ad that is not mine is still refused', notMine.s === 403, `${notMine.s} ${notMine.t}`);
const self = await call(`/api/wanted/${W}/offer`, asker, 'POST', { listing_id: ad1 });
ok('a stranger cannot answer with someone else\'s ad', self.s === 403, `${self.s} ${self.t}`);

// ---- the board carries my own offers ----
const asSeller = (await call('/api/wanted', seller)).j.posts.find((p) => p.id === W);
ok('the board tells the seller which of their ads already answered', JSON.stringify((asSeller?.my_offer_listing_ids || []).slice().sort()) === JSON.stringify([ad1, ad2].slice().sort()), JSON.stringify(asSeller?.my_offer_listing_ids));
const asAsker = (await call('/api/wanted', asker)).j.posts.find((p) => p.id === W);
ok('and the person who asked has none', Array.isArray(asAsker?.my_offer_listing_ids) && asAsker.my_offer_listing_ids.length === 0, JSON.stringify(asAsker?.my_offer_listing_ids));
const anon = (await call('/api/wanted')).j.posts.find((p) => p.id === W);
ok('a visitor gets no field at all', anon && !('my_offer_listing_ids' in anon), JSON.stringify(Object.keys(anon || {})));

// ---- a closed request keeps refusing the offer, whatever the table says ----
await call(`/api/wanted/${W}/close`, asker, 'POST', {});
const onClosed = await call(`/api/wanted/${W}/offer`, seller, 'POST', { listing_id: ad1 });
ok('a closed request answers 404, not 409', onClosed.s === 404, `${onClosed.s} ${onClosed.t}`);

gate.report();
process.exit(gate.state.failed ? 1 : 0);
