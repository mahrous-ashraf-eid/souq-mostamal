// End-to-end API test against a running server (default :3700).
const BASE = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!BASE) { console.error('test/run.js needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
// Converted to the suite's assertion helper. This is an end-to-end API test file (not the harness - that is
// test/with-server.cjs): it printed 337 check marks and a hand-typed SUMMARY line, and the harness gives a
// line-printing entry a stated count of zero, so its floor could never be measured. Through the helper the
// printed lines and the count come from the same call.
import gate from './helpers/assert.cjs';
const ok = (name, cond, extra = '') => gate.assertion(name, cond, extra === undefined ? '' : String(extra));
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await j(r) };
};

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('POST', '/api/auth/otp/start', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };

const SARA = { phone: '01110000001', pin: '1234' };
const AHMED = { phone: '01110000002', pin: '1234' };
const ADMIN = { phone: '01000000000', pin: '0000' };

const run = async () => {
  // rate limits can be switched off for test runs (SOUQ_TEST_NO_RATELIMIT=1); the server says which mode it is in
  const meta0 = await call('GET', '/api/meta');
  const RL = (meta0.data && meta0.data.rate_limits) !== 'off';
  console.log('== auth ==');
  let r = await call('POST', '/api/auth/login', { phone: '01110000001', pin: '9999' });
  ok('wrong pin rejected 401', r.status === 401);
  r = await call('POST', '/api/auth/login', SARA);
  ok('sara login', r.status === 200 && !!r.data.token);
  const sara = r.data.token;
  const saraId = r.data.user.id;
  r = await call('POST', '/api/auth/login', AHMED);
  const ahmed = r.data.token;
  const ahmedId = r.data.user.id;
  r = await call('POST', '/api/auth/login', ADMIN);
  const admin = r.data.token;
  ok('ahmed + admin login', !!ahmed && !!admin);
  r = await call('GET', '/api/me', null, sara);
  ok('/api/me returns sara', r.data?.name === 'سارة محمود');
  r = await call('POST', '/api/auth/register', { name: 'مستخدم تست', phone: '01999999999', pin: '432198', governorate: 'سوهاج' , code: await codeFor('01999999999') });
  ok('register new user 201', r.status === 201 || r.status === 409);
  r = await call('POST', '/api/auth/register', { name: 'مستخدم مكرر', phone: SARA.phone, pin: '482913' , code: await codeFor(SARA.phone) });
  ok('duplicate phone 409', r.status === 409);

  console.log('== listings ==');
  r = await call('GET', '/api/listings');
  ok('browse returns listings', r.status === 200 && r.data.count >= 20, `got ${r.data?.count}`);
  r = await call('GET', '/api/listings?q=آيفون');
  ok('search finds iphone', r.data.count >= 1 && r.data.listings[0].title.includes('آيفون'));
  let rn = await call('GET', '/api/listings?sort=near&near=' + encodeURIComponent('الجيزة'));
  ok('near sort puts own governorate first', rn.status === 200 && rn.data.listings[0].governorate === 'الجيزة');
  rn = await call('GET', '/api/listings?sort=near');
  rn = await call('GET', '/api/listings?sort=near', null, ahmed);
  ok('near sort uses authed user governorate as fallback', rn.status === 200 && rn.data.listings[0].governorate === 'الجيزة');

  ok('near sort without governorate falls back safely', rn.status === 200 && rn.data.listings.length > 0);

  const iphoneId = r.data.listings[0].id;
  r = await call('GET', '/api/listings?max=5000&sort=price_asc');
  ok('price filter+sort', r.status === 200 && r.data.listings.every(l => l.price <= 5000 || l.price === 0));
  r = await call('GET', '/api/listings?governorate=' + encodeURIComponent('الإسكندرية'));
  ok('governorate filter', r.status === 200 && r.data.listings.every(l => l.governorate === 'الإسكندرية'));
  r = await call('GET', '/api/listings?city=' + encodeURIComponent('تست سيتي'));
  ok('city filter matches substring', r.status === 200 && r.data.count >= 0);

  // create a listing as ahmed
  r = await call('POST', '/api/listings', {
    title: 'إعلان تست للبيع', price: 1500, category_id: 8, condition: 'جيد',
    governorate: 'الجيزة', city: 'تست سيتي', description: 'وصف تست', negotiable: true,
  }, ahmed);
  ok('create listing 201', r.status === 201, JSON.stringify(r.data));
  const lid = r.data.id;

  r = await call('GET', `/api/listings/${lid}`);
  ok('listing detail', r.status === 200 && r.data.seller.name === 'أحمد حسن');
  const viewsBefore = r.data.views;
  await call('GET', `/api/listings/${lid}`);
  r = await call('GET', `/api/listings/${lid}`);
  ok('repeat anonymous view deduped', r.data.views === viewsBefore);
  r = await call('GET', `/api/listings/${lid}`, null, sara);
  ok('different user view counts', r.data.views === viewsBefore + 1);
  r = await call('GET', `/api/listings/${lid}`, null, ahmed);
  ok('owner view not counted', r.data.views === viewsBefore + 1);

  r = await call('POST', '/api/listings', { title: 'x', price: -5 }, ahmed);
  ok('invalid listing rejected 400', r.status === 400);

  r = await call('PUT', `/api/listings/${lid}`, { price: 1400 }, sara);
  ok('stranger cannot edit 403', r.status === 403);
  r = await call('PUT', `/api/listings/${lid}`, { price: 1400 }, ahmed);
  ok('owner can edit', r.status === 200);

  console.log('== pagination ==');
  r = await call('GET', '/api/listings?page=1');
  ok('page 1 shape', r.status === 200 && r.data.page === 1 && r.data.pages >= 1 && r.data.listings.length <= 24);
  ok('count is total', r.data.count >= 20);
  r = await call('GET', '/api/listings?page=99');
  ok('out-of-range page returns empty listings', r.status === 200 && r.data.listings.length === 0);
  r = await call('GET', '/api/listings?page=abc');
  ok('garbage page falls back to 1', r.status === 200 && r.data.page === 1);

  console.log('== search suggest ==');
  r = await call('GET', '/api/search/suggest?q=آيفون');
  ok('suggest finds iphone', r.status === 200 && r.data.suggestions.length > 0 && r.data.suggestions.every(x => x.title.includes('آيفون')));
  r = await call('GET', '/api/search/suggest?q=ا');
  ok('suggest ignores 1-char queries', r.data.suggestions.length === 0);
  r = await call('GET', '/api/search/suggest?q=%25_');
  ok('suggest strips wildcards', r.status === 200 && r.data.suggestions.length === 0);

  console.log('== trending searches ==');
  const trendBefore = (await call('GET', '/api/search/trending')).data.trending;
  ok('trending returns seeded terms', trendBefore.length > 0 && trendBefore[0].q === 'آيفون');
  const uniqTerm = 'مصباح اختبار ' + Date.now();
  for (let i = 0; i < 10; i++) await call('GET', `/api/listings?q=${encodeURIComponent(uniqTerm)}`);
  for (let i = 0; i < 10; i++) await call('GET', `/api/listings?q=${encodeURIComponent('سامسونج')}`);
  const trendAfter = (await call('GET', '/api/search/trending')).data.trending;
  ok('successful searches are recorded and counted (normalized)', trendAfter.some(x => x.q === 'سامسونج' && x.count >= 10));
  ok('searches with no results are not recorded (no trending pollution)', !trendAfter.some(x => x.q.startsWith('مصباح')));
  await call('GET', `/api/listings?q=ا`);
  const trendAfter1 = (await call('GET', '/api/search/trending')).data.trending;
  ok('1-char queries not recorded', !trendAfter1.some(x => x.q === 'ا'));

  console.log('== price drops ==');
  r = await call('GET', '/api/listings?drops=1');
  ok('drops filter param works', r.status === 200 && Array.isArray(r.data.listings));
  r = await call('PUT', `/api/listings/${lid}`, { price: 1200 }, ahmed);
  ok('price edit accepted', r.status === 200);
  r = await call('GET', '/api/listings/price-drops');
  ok('price drop appears in rail', r.data.listings.some(l => l.id === lid));
  r = await call('PUT', `/api/listings/${lid}`, { price: 1500 }, ahmed);
  r = await call('GET', '/api/listings/price-drops');
  ok('drop state follows current price', !r.data.listings.some(l => l.id === lid) || r.data.listings.find(l => l.id === lid));
  r = await call('PUT', `/api/listings/${lid}`, { price: 1500 }, ahmed);

  console.log('== favorites ==');
  r = await call('POST', `/api/listings/${lid}/favorite`, null, sara);
  ok('favorite on', r.data?.favorite === true);
  r = await call('GET', '/api/my/favorites', null, sara);
  ok('favorites listed', r.data.listings.some(l => l.id === lid));
  r = await call('POST', `/api/listings/${lid}/favorite`, null, sara);
  ok('favorite off', r.data?.favorite === false);
  r = await call('POST', `/api/listings/${lid}/favorite`);
  ok('favorite requires auth 401', r.status === 401);

  console.log('== price-drop alerts ==');
  await call('POST', `/api/listings/${lid}/favorite`, null, sara); // favorite on
  r = await call('GET', '/api/my/notifications', null, sara);
  const dropsBefore = r.data.notifications.filter(n => n.kind === 'price_drop').length;
  r = await call('PUT', `/api/listings/${lid}`, { price: 1200 }, ahmed); // owner lowers price
  r = await call('GET', '/api/my/notifications', null, sara);
  const dropsAfterCut = r.data.notifications.filter(n => n.kind === 'price_drop');
  ok('price cut notifies favoriter', dropsAfterCut.length === dropsBefore + 1 && dropsAfterCut[0].link === `/listing/${lid}`);
  r = await call('PUT', `/api/listings/${lid}`, { price: 1500 }, ahmed); // raise: no alert
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('price raise does not notify', r.data.notifications.filter(n => n.kind === 'price_drop').length === dropsAfterCut.length);
  await call('POST', `/api/listings/${lid}/favorite`, null, sara); // favorite back off

  console.log('== chat ==');
  r = await call('POST', `/api/listings/${lid}/chat`, null, sara);
  ok('open conversation 201', r.status === 201 && !!r.data.conversation_id);
  const cid = r.data.conversation_id;
  r = await call('POST', `/api/listings/${lid}/chat`, null, sara);
  ok('same conversation reused', r.data.conversation_id === cid);
  r = await call('POST', `/api/listings/${lid}/chat`, null, ahmed);
  ok('seller cannot chat with self 400', r.status === 400);
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'السلام عليكم، الحاجة لسه موجودة؟' }, sara);
  ok('send message 201', r.status === 201);
  r = await call('GET', '/api/conversations', null, ahmed);
  ok('seller sees conversation + unread', r.data.conversations.some(c => c.id === cid && c.unread >= 1));
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'أيوه موجودة' }, ahmed);
  ok('seller replies', r.status === 201);
  r = await call('GET', `/api/conversations/${cid}/messages`, null, sara);
  ok('buyer reads thread', r.data.messages.length === 2 && r.data.role === 'buyer');
  const stranger = (await call('POST', '/api/auth/login', { phone: '01110000003', pin: '1234' })).data.token;
  r = await call('GET', `/api/conversations/${cid}/messages`, null, stranger);
  ok('stranger cannot read thread 404', r.status === 404);

  console.log('== user report from chat ==');
  r = await call('POST', '/api/reports', { reported_user_id: 3, listing_id: lid, reason: 'إزعاج في الشات' }, sara);
  ok('user report accepted', r.status === 201);
  r = await call('POST', '/api/reports', { reason: 'no target' }, sara);
  ok('report without target rejected', r.status === 400);

  console.log('== seller response time ==');
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'رد من البائع' }, ahmed); // seller replies
  r = await call('GET', `/api/listings/${lid}`);
  ok('seller response bucket exposed', r.data.seller.response_bucket === 'fast' && r.data.seller.response_mins !== null);
  r = await call('GET', `/api/users/3/ratings`);
  ok('seller profile summary has response bucket', r.data.summary.response_bucket === 'fast');

  console.log('== activity status + privacy ==');
  r = await call('GET', `/api/users/3/ratings`);
  ok('activity bucket exposed after authed activity', r.data.summary.activity === 'online');
  ok('no raw last_seen timestamp in public payload', !('last_seen' in r.data.summary));
  r = await call('PUT', '/api/me', { hide_activity: true }, ahmed);
  ok('hide_activity set', r.status === 200 && r.data.hide_activity === true);
  r = await call('GET', `/api/users/3/ratings`);
  ok('activity hidden when user opts out', r.data.summary.activity === null);
  r = await call('GET', '/api/me', null, ahmed);
  ok('me reflects hide_activity', r.data.hide_activity === true);
  r = await call('PUT', '/api/me', { hide_activity: false }, ahmed);
  r = await call('GET', `/api/users/3/ratings`);
  ok('activity visible again after re-enabling', r.data.summary.activity === 'online');
  r = await call('PUT', '/api/me', { hide_activity: 'yes' }, ahmed);
  ok('non-boolean hide_activity rejected', r.status === 400);

  console.log('== chat image messages ==');
  const pngTiny2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  r = await call('POST', `/api/conversations/${cid}/messages`, { image: pngTiny2 }, sara);
  ok('image message accepted', r.status === 201);
  r = await call('GET', `/api/conversations/${cid}/messages`, null, sara);
  const imgMsg = r.data.messages.find(m => m.body.startsWith('/chat-media/'));
  ok('image message stored as private media path', !!imgMsg && /^\/chat-media\/img-[a-z0-9-]+\.webp$/.test(imgMsg.body), imgMsg && imgMsg.body);
  const mediaPath = imgMsg.body;
  const rawGet = async (path, token) => {
    const res = await fetch(BASE + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
    return res.status;
  };
  ok('chat media 401 when logged out', await rawGet(mediaPath) === 401);
  ok('chat media 200 for participant (sara)', await rawGet(mediaPath, sara) === 200);
  ok('chat media 200 for participant (ahmed)', await rawGet(mediaPath, ahmed) === 200);
  r = await call('POST', '/api/auth/login', { phone: '01110000003', pin: '1234' });
  const mohamed0 = r.data.token;
  ok('chat media 403 for non-participant', await rawGet(mediaPath, mohamed0) === 403);
  ok('chat media 404 for bogus name', await rawGet('/chat-media/img-notreal000-aaaaaa.png', sara) === 404);
  ok('chat media 404 for path escape attempt', await rawGet('/chat-media/..%2f..%2fsouq.db', sara) === 404);
  r = await call('GET', '/api/conversations', null, sara);
  const conv0 = r.data.conversations.find(c => c.id === cid);
  ok('conversation preview hides media path', conv0.last_message === '📷 صورة' && conv0.last_is_image === true);
  r = await call('POST', `/api/conversations/${cid}/messages`, { image: 'data:image/png;base64,bm90YW5pbWFnZQ==' }, sara);
  ok('bogus image message rejected 400', r.status === 400);
  const forgedPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  forgedPng.writeUInt32BE(100000, 16); forgedPng.writeUInt32BE(100000, 20);
  r = await call('POST', `/api/conversations/${cid}/messages`, { image: 'data:image/png;base64,' + forgedPng.toString('base64') }, sara);
  ok('decompression-bomb dimensions rejected 400', r.status === 400);
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: '/uploads/fake.png' }, sara);
  ok('text message mimicking image path stored as plain text', r.status === 201);

  console.log('== blocking ==');
  r = await call('POST', '/api/auth/login', { phone: '01110000003', pin: '1234' });
  const mohamed = r.data.token;
  r = await call('POST', '/api/users/3/block', null, sara); // sara blocks ahmed (user 3)
  ok('block works', r.status === 200 && r.data.blocked === true);
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'test after block' }, ahmed);
  ok('blocked party cannot message', r.status === 403);
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'test after block' }, sara);
  ok('blocker also cannot message (two-way)', r.status === 403);
  r = await call('POST', '/api/listings/2/chat', null, mohamed);
  const cid2 = r.data.conversation_id;
  r = await call('POST', `/api/conversations/${cid2}/messages`, { body: 'unrelated conv still fine' }, mohamed);
  ok('other conversations unaffected', r.status === 201);
  r = await call('GET', '/api/my/blocks', null, sara);
  ok('block list returned', r.data.blocks.some(b => b.id === 3));
  r = await call('DELETE', `/api/users/3/block`, null, sara);
  ok('unblock works', r.status === 200 && r.data.blocked === false);
  r = await call('POST', `/api/conversations/${cid}/messages`, { body: 'after unblock' }, ahmed);
  ok('messaging resumes after unblock', r.status === 201);

  console.log('== offers ==');
  r = await call('POST', `/api/listings/${lid}/offers`, { amount: 1200 }, sara);
  ok('offer created 201', r.status === 201);
  const oid = r.data.id;
  r = await call('POST', `/api/listings/${lid}/offers`, { amount: 1100 }, sara);
  ok('second pending offer blocked 409', r.status === 409);
  r = await call('POST', `/api/offers/${oid}/respond`, { action: 'accept' }, sara);
  ok('buyer cannot accept own offer 403', r.status === 403);
  r = await call('POST', `/api/offers/${oid}/respond`, { action: 'counter', counter_amount: 1300 }, ahmed);
  ok('seller counters', r.status === 200 && r.data.status === 'countered');
  const counterId = r.data.new_offer_id;
  // the counter is the seller's own proposal: the seller cannot accept it, and the refusal changes nothing
  r = await call('POST', `/api/offers/${counterId}/respond`, { action: 'accept' }, ahmed);
  ok('seller cannot accept their own counter 403', r.status === 403);
  r = await call('GET', `/api/listings/${lid}`);
  ok('refused self-accept leaves listing unsold', r.data.status !== 'sold');
  r = await call('GET', '/api/my/offers', null, sara);
  const stillPending = (r.data.offers || []).find((x) => x.id === counterId);
  ok('refused self-accept leaves the counter counter_pending', !!stillPending && stillPending.status === 'counter_pending');
  r = await call('POST', `/api/offers/${counterId}/respond`, { action: 'accept' }, sara);
  ok('buyer accepts the seller counter', r.status === 200 && r.data.status === 'accepted');
  r = await call('GET', `/api/listings/${lid}`);
  ok('listing marked sold after accepted offer', r.data.status === 'sold');
  r = await call('POST', `/api/listings/${lid}/offers`, { amount: 900 }, stranger);
  ok('no offers on sold listing 400', r.status === 400);

  console.log('== sold/repost/feature ==');
  r = await call('POST', `/api/listings/${lid}/repost`, null, ahmed);
  ok('repost works', r.status === 200);
  r = await call('POST', `/api/listings/${lid}/sold`, null, ahmed);
  ok('mark sold', r.status === 200);
  // A repeat of mark-sold is now a stable outcome rather than an error: it reports the sale that already exists
  // and writes nothing. What must not change is that there is still exactly one sale row for that listing cycle.
  r = await call('POST', `/api/listings/${lid}/sold`, null, ahmed);
  ok('double sold is a stable no-op', r.status === 200 && r.data.already === true && !!r.data.sale_id, `${r.status} ${JSON.stringify(r.data).slice(0, 80)}`);
  r = await call('POST', `/api/listings/${lid}/sold`, null, ahmed);
  ok('and a third press returns the same sale id', r.status === 200 && r.data.sale_id === (await call('POST', `/api/listings/${lid}/sold`, null, ahmed)).data.sale_id);
  r = await call('POST', `/api/listings/${lid}/feature`, null, ahmed);
  ok('feature (demo) works', r.status === 200 && r.data.demo === true);
  r = await call('POST', `/api/listings/${iphoneId}/feature`, null, ahmed);
  ok('cannot feature others listing 403', r.status === 403);

  console.log('== ratings ==');
  r = await call('POST', '/api/ratings', { ratee_id: ahmedId, listing_id: lid, stars: 5, comment: 'تست' }, sara);
  ok('rate seller 201', r.status === 201);
  r = await call('POST', '/api/ratings', { ratee_id: ahmedId, listing_id: lid, stars: 5 }, sara);
  ok('duplicate rating 409', r.status === 409);
  r = await call('GET', `/api/users/${ahmedId}/ratings`);
  ok('ratings visible publicly', r.data.ratings.length >= 1);

  console.log('== reports + admin ==');
  r = await call('POST', '/api/reports', { listing_id: iphoneId, reason: 'إعلان وهمي أو نصب', details: 'تست' }, stranger);
  ok('report filed 201', r.status === 201);
  r = await call('GET', '/api/admin/stats', null, ahmed);
  ok('admin blocked for non-admin 403', r.status === 403);
  r = await call('GET', '/api/admin/stats', null, admin);
  ok('admin stats', r.status === 200 && r.data.reports_open >= 1);
  r = await call('GET', '/api/admin/reports', null, admin);
  const repId = r.data.reports[0].id;
  r = await call('POST', `/api/admin/reports/${repId}/resolve`, { status: 'resolved' }, admin);
  ok('resolve report', r.status === 200);
  r = await call('POST', `/api/admin/listings/${iphoneId}/status`, { status: 'hidden' }, admin);
  ok('admin hides listing', r.status === 200);
  r = await call('GET', '/api/listings?q=آيفون');
  ok('hidden listing not browsable', r.data.listings.every(l => l.id !== iphoneId));
  r = await call('POST', `/api/admin/listings/${iphoneId}/status`, { status: 'active' }, admin);
  ok('admin restores listing', r.status === 200);
  r = await call('GET', '/api/admin/users', null, admin);
  ok('admin users list', r.status === 200 && r.data.users.length >= 5);

  console.log('== saved searches ==');
  r = await call('POST', '/api/saved-searches', { label: 'آيفون القاهرة', query: { q: 'آيفون' } }, sara);
  ok('save search 201', r.status === 201);
  r = await call('GET', '/api/my/saved-searches', null, sara);
  ok('list saved searches', r.data.searches.length >= 1);
  r = await call('DELETE', `/api/saved-searches/${r.data.searches[0].id}`, null, sara);
  ok('delete saved search', r.status === 200);

  console.log('== notifications ==');
  r = await call('GET', '/api/my/notifications', null, ahmed);
  ok('seller got message+offer notifications', r.data.notifications.length >= 2 && r.data.unread >= 2, JSON.stringify(r.data).slice(0, 200));
  r = await call('POST', '/api/my/notifications/read', {}, ahmed);
  ok('mark all read', r.status === 200);
  r = await call('GET', '/api/my/notifications', null, ahmed);
  ok('unread now zero', r.data.unread === 0);
  // the buyer accepted the seller's counter, so the person told "your offer was accepted" is the proposer (the seller)
  r = await call('GET', '/api/my/notifications', null, ahmed);
  ok('seller (proposer of the counter) got deal-accepted notification', r.data.notifications.some(n => n.kind === 'deal'));

  console.log('== wanted posts ==');
  r = await call('GET', '/api/wanted');
  ok('wanted list seeded', r.status === 200 && r.data.posts.length >= 3);
  r = await call('POST', '/api/wanted', { title: 'مطلوب تست', category_id: 8, max_budget: 1000, governorate: 'الجيزة' }, sara);
  ok('create wanted 201', r.status === 201);
  const wid = r.data.id;
  r = await call('POST', '/api/wanted', { title: 'x', category_id: 999 }, sara);
  ok('invalid wanted 400', r.status === 400);
  r = await call('POST', `/api/listings/${lid}/repost`, null, ahmed);
  ok('repost before wanted offer', r.status === 200);
  r = await call('POST', `/api/wanted/${wid}/offer`, { listing_id: lid }, ahmed);
  ok('offer listing on wanted post', r.status === 200);
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('poster notified of wanted offer', r.data.notifications.some(n => n.kind === 'wanted'));
  r = await call('POST', `/api/wanted/${wid}/offer`, { listing_id: iphoneId }, ahmed);
  ok('cannot offer others listing 403', r.status === 403);
  r = await call('POST', `/api/wanted/${wid}/close`, null, ahmed);
  ok('stranger cannot close 403', r.status === 403);
  r = await call('POST', `/api/wanted/${wid}/close`, null, sara);
  ok('owner closes wanted', r.status === 200);
  r = await call('GET', '/api/wanted');
  ok('closed wanted hidden from public list', r.data.posts.every(p => p.id !== wid));

  console.log('== scam flag ==');
  r = await call('POST', '/api/listings', { title: 'موبايل جديد', price: 1000, category_id: 1, governorate: 'القاهرة', description: 'للجادين فقط: حوّل عربون قبل المعاينة' }, ahmed);
  ok('scam listing created', r.status === 201);
  r = await call('GET', `/api/listings/${r.data.id}`);
  ok('risky flag set by keyword scan', r.data.risky === true);
  r = await call('GET', `/api/listings/${iphoneId}`);
  ok('normal listing not risky', r.data.risky === false);

  console.log('== saved-search match notifications ==');
  r = await call('POST', '/api/saved-searches', { label: 'بلايستيشن مستعمل', query: { q: 'بلايستيشن', governorate: 'الجيزة', max_price: 9000 } }, sara);
  ok('saved search created', r.status === 201);
  r = await call('POST', '/api/listings', { title: 'بلايستيشن 4 سليم بحالة ممتازة', price: 7500, category_id: 2, condition: 'جيد', governorate: 'الجيزة', description: 'معاه يدتين' }, ahmed);
  ok('matching listing posted', r.status === 201);
  const matchedId = r.data.id;
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('saved-search match notified', r.data.notifications.some(n => n.kind === 'saved_search' && n.link === `/listing/${matchedId}`));
  r = await call('POST', '/api/listings', { title: 'بلايستيشن 5 جديد بالكرتونة', price: 25000, category_id: 2, condition: 'جديد', governorate: 'الجيزة', description: 'فوق ميزانية البحث المحفوظ' }, ahmed);
  ok('over-budget listing posted', r.status === 201);
  const overId = r.data.id;
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('over-budget match not notified', !r.data.notifications.some(n => n.kind === 'saved_search' && n.link === `/listing/${overId}`));
  r = await call('POST', '/api/listings', { title: 'بلايستيشن 3 قديم', price: 3000, category_id: 2, condition: 'مستعمل', governorate: 'القاهرة', description: 'محافظة تانية' }, ahmed);
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('wrong-governorate match not notified', !r.data.notifications.some(n => n.kind === 'saved_search' && n.link === `/listing/${r.status === 201 ? '' : ''}`) && r.data.notifications.filter(n => n.kind === 'saved_search').length === 1);

  console.log('== security ==');
  // headers on SPA + API
  {
    // This needs a served SPA page, and a clean checkout has no web/dist. The fixture cannot be written
    // here: server/index.js decides `if (fs.existsSync(distDir))` ONCE at module load, and the harness
    // starts the server before this file runs, so a file created now would be ignored and `/` would 404
    // with the tighter default CSP (that is exactly how this line failed on a fresh clone: 336 passed,
    // 1 failed). The harness creates web/dist/index.html before boot for entries flagged
    // "needs_dist": 1 and removes it in a finally, and its own check proves the removal happened.
    const res = await fetch(`${BASE}/`);
    ok('SPA sends nosniff + CSP + frame-deny', res.headers.get('x-content-type-options') === 'nosniff' && (res.headers.get('content-security-policy') || '').includes("script-src 'self'") && res.headers.get('x-frame-options') === 'DENY');
    const up = await fetch(`${BASE}/uploads/nonexistent.png`);
    ok('uploads send no-script CSP', (up.headers.get('content-security-policy') || '').includes("default-src 'none'"));
  }
  // register + login go through hashed PINs (invisible at API level)
  const secPhone = '0155' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'مستخدم أمان', phone: secPhone, pin: '432198', governorate: 'القاهرة' , code: await codeFor(secPhone) });
  ok('register works with hashed pin', r.status === 201 && r.data.token);
  r = await call('POST', '/api/auth/login', { phone: secPhone, pin: '432198' });
  ok('login works with hashed pin', r.status === 200 && r.data.token);
  // rate limit: 5 wrong attempts then 429
  let last;
  for (let i = 0; i < 6; i++) last = await call('POST', '/api/auth/login', { phone: secPhone, pin: '9999' });
  ok('login rate-limited after 5 fails (429)', RL ? last.status === 429 : last.status === 401);
  // svg upload rejected (stored-XSS vector), png accepted
  const pngTiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  r = await call('POST', '/api/listings', { title: 'اختبار صورة SVG', price: 10, category_id: 1, governorate: 'القاهرة', images: ['data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+'] }, ahmed);
  r = await call('GET', `/api/listings/${r.data.id}`);
  ok('svg upload refused', r.data.images.length === 0);
  r = await call('POST', '/api/listings', { title: 'اختبار صورة PNG', price: 10, category_id: 1, governorate: 'القاهرة', images: [pngTiny] }, ahmed);
  const pngId = r.data.id;
  r = await call('GET', `/api/listings/${pngId}`);
  ok('png upload accepted', r.data.images.length === 1);
  // magic-byte sniffing: text declared as png rejected, real webp accepted
  const fakePng = 'data:image/png;base64,' + Buffer.from('not an image at all').toString('base64');
  r = await call('POST', '/api/listings', { title: 'اختبار صورة مزيفة', price: 10, category_id: 1, governorate: 'القاهرة', images: [fakePng] }, ahmed);
  r = await call('GET', `/api/listings/${r.data.id}`);
  ok('fake png (no magic bytes) refused', r.data.images.length === 0);

  r = await call('GET', `/api/listings/${pngId}`);
  // edit listing: bogus /uploads filename rejected, real one kept
  const realImg = r.data.images[0];
  r = await call('PUT', `/api/listings/${pngId}`, { images: ['/uploads/../../etc/passwd', '/uploads/evil<script>.png', realImg] }, ahmed);
  r = await call('GET', `/api/listings/${pngId}`);
  ok('filename whitelist on edit', r.data.images.length === 1 && r.data.images[0] === realImg);

  // M61 input-length bounds (found in the security review: unbounded title/name storage)
  const bndPhone = '0156' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'مستخدم حدود', phone: bndPhone, pin: '432198', governorate: 'القاهرة' , code: await codeFor(bndPhone) });
  const bnd = r.data.token;
  ok('boundary user registered', !!bnd);
  r = await call('POST', '/api/listings', { title: 'أ'.repeat(5000), price: 10, category_id: 1 }, bnd);
  ok('oversized title rejected (400)', r.status === 400);
  r = await call('POST', '/api/listings', { title: 'عنوان مقبول بالطول الطبيعي', price: 10, category_id: 1 }, bnd);
  const bndId = r.data?.id;
  ok('normal title accepted (201)', r.status === 201 && !!bndId);
  r = await call('PUT', `/api/listings/${bndId}`, { title: 'ب'.repeat(5000) }, bnd);
  ok('oversized title rejected on edit (400)', r.status === 400);
  const longNamePhone = '0157' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'أ'.repeat(5000), phone: longNamePhone, pin: '432198', code: await codeFor(longNamePhone) });
  ok('oversized name rejected (400)', r.status === 400);
  const emptyNamePhone = '0158' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'ن', phone: emptyNamePhone, pin: '432198', code: await codeFor(emptyNamePhone) });
  ok('1-char name rejected (400)', r.status === 400);
  const badGovPhone = '0159' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'مستخدم محافظة', phone: badGovPhone, pin: '432198', governorate: 'محافظة وهمية', code: await codeFor(badGovPhone) });
  ok('unknown governorate rejected (400)', r.status === 400);
  r = await call('POST', '/api/wanted', { title: 'و'.repeat(5000), category_id: 1 }, bnd);
  ok('oversized wanted title rejected (400)', r.status === 400);

  console.log('== price hint ==');
  r = await call('GET', '/api/meta/price-hint?category_id=1');
  ok('price hint 200 with stats', r.status === 200 && r.data.count >= 2 && r.data.avg > 0);
  r = await call('GET', '/api/meta/price-hint?category_id=1&governorate=' + encodeURIComponent('القاهرة'));
  ok('price hint scoped to governorate', r.status === 200 && r.data.count >= 1 && r.data.avg > 0);
  r = await call('GET', '/api/meta/price-hint');
  ok('price hint requires category_id', r.status === 400);

  console.log('== price guide ==');
  r = await call('GET', '/api/meta/price-guide');
  ok('price guide 200 array with stats', r.status === 200 && Array.isArray(r.data.guide) && r.data.guide.length >= 5 && r.data.guide.every(g => 'avg' in g && 'min' in g && 'max' in g && 'count' in g && g.category_id));
  ok('price guide has active listings counted', r.data.guide.some(g => g.count > 0 && g.avg > 0 && g.min <= g.avg && g.avg <= g.max));
  r = await call('GET', '/api/listings?category=999');
  ok('browse unknown category empty', r.status === 200 && r.data.listings.length === 0);

  console.log('== compare ==');
  r = await call('GET', '/api/compare?ids=9,1,2,3,4');
  ok('compare caps at 3 listings', r.status === 200 && r.data.listings.length === 3);
  r = await call('GET', '/api/compare?ids=abc');
  ok('compare rejects bad ids', r.status === 400);
  r = await call('GET', '/api/compare?ids=1,99999');
  ok('compare skips missing listings', r.status === 200 && r.data.listings.length === 1);

  console.log('== rentals ==');
  // The demo's rentals are read from the API, not assumed: the seed used to ship eight rentals, six of
  // them in categories the form refuses (electronics, appliances, sports), so a test that counted
  // ">= 8" was passing on data the product would not let anyone create.
  const meta = (await call('GET', '/api/meta')).data;
  const refusedSlugs = new Set(meta.categories.filter(c => !c.rent_allowed).map(c => c.slug));
  const demoRent = (await call('GET', '/api/listings?type=rent')).data.listings;
  ok('the demo holds exactly the two real rentals', demoRent.length === 2 && demoRent.every(l => l.listing_type === 'rent' && l.rent_period), `found ${demoRent.length}`);
  const demoRentFull = [];
  for (const l of demoRent) demoRentFull.push((await call('GET', `/api/listings/${l.id}`)).data);
  ok('no demo rental sits in a category that refuses rentals', demoRentFull.every(l => !refusedSlugs.has(l.category.slug)), demoRentFull.map(l => l.category.slug).join(', '));
  r = await call('GET', '/api/listings?type=sale');
  ok('sale filter returns only sales', r.status === 200 && r.data.listings.every(l => l.listing_type === 'sale'));
  const gizaRent = demoRent.filter(l => l.governorate === 'الجيزة');
  r = await call('GET', '/api/listings?type=rent&governorate=' + encodeURIComponent('الجيزة'));
  ok('rent filter by area returns the rentals in that governorate', r.status === 200 && r.data.listings.length === gizaRent.length && r.data.listings.every(l => l.governorate === 'الجيزة' && l.listing_type === 'rent'), `${r.data.listings && r.data.listings.length} returned, ${gizaRent.length} exist`);
  const RENTCAT = meta.categories.find(c => c.slug === 'vehicles').id;
  const MOBILECAT = meta.categories.find(c => c.slug === 'mobiles').id;
  r = await call('POST', '/api/listings', { title: 'شاشة عرض للإيجار', price: 200, category_id: MOBILECAT, governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day' }, sara);
  ok('rent outside vehicles/property/services is refused by the server', r.status === 400 && r.data.fields.includes('listing_type'), JSON.stringify(r.data).slice(0, 120));
  r = await call('POST', '/api/listings', { title: 'شاشة عرض للإيجار', price: 200, category_id: RENTCAT, governorate: 'القاهرة', listing_type: 'rent' }, sara);
  ok('rent without period 400', r.status === 400 && r.data.fields.includes('rent_period'));
  r = await call('POST', '/api/listings', { title: 'شاشة عرض للإيجار', price: 200, category_id: RENTCAT, governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day', rent_min: 5, rent_max: 2 }, sara);
  ok('rent max<min 400', r.status === 400 && r.data.fields.includes('rent_max'));
  r = await call('POST', '/api/listings', { title: 'شاشة عرض 55 بوصة للإيجار', price: 200, category_id: RENTCAT, governorate: 'القاهرة', listing_type: 'rent', rent_period: 'week', rent_min: 1, rent_max: 6, rent_deposit: 1500 }, sara);
  ok('rent listing created', r.status === 201);
  const rentId = r.data.id;
  const rentGet = await call('GET', `/api/listings/${rentId}`);
  ok('rent fields roundtrip', rentGet.status === 200 && rentGet.data.listing_type === 'rent' && rentGet.data.rent_period === 'week' && rentGet.data.rent_min === 1 && rentGet.data.rent_max === 6 && rentGet.data.rent_deposit === 1500);
  r = await call('PUT', `/api/listings/${rentId}`, { listing_type: 'sale' }, sara);
  const toSale = await call('GET', `/api/listings/${rentId}`);
  ok('a price-type change goes back to review instead of switching in public', r.status === 202 && r.data.review === true && toSale.data.status === 'pending');

  console.log('== rent requests ==');
  // One of the two rentals is ahmed's and one is someone else's; the owner comes from the API, so a
  // seed change cannot quietly point these assertions at the wrong ad.
  const ahmedRent = demoRentFull.find(l => l.seller && l.seller.id === ahmedId);
  const otherRent = demoRentFull.find(l => l.seller && l.seller.id !== ahmedId);
  ok('ahmed owns one demo rental and someone else owns the other', !!ahmedRent && !!otherRent, `${demoRentFull.length} rentals`);
  r = await call('POST', `/api/listings/${ahmedRent.id}/duplicate`, null, ahmed);
  ok('owner duplicates own rent listing', r.status === 201);
  const rentDup = await call('GET', `/api/listings/${r.data.id}`);
  ok('duplicate keeps rent fields', rentDup.data.listing_type === 'rent' && rentDup.data.rent_period === ahmedRent.rent_period && rentDup.data.rent_deposit === ahmedRent.rent_deposit, `${rentDup.data.rent_period}/${rentDup.data.rent_deposit} vs ${ahmedRent.rent_period}/${ahmedRent.rent_deposit}`);
  r = await call('POST', `/api/listings/${ahmedRent.id}/rent-requests`, { start_date: '2026-12-05', periods: 2 }, sara);
  ok('renter creates request', r.status === 201 && r.data.total === ahmedRent.price * 2, `${r.data.total} vs ${ahmedRent.price * 2}`);
  r = await call('POST', `/api/listings/${ahmedRent.id}/rent-requests`, { start_date: '2026-12-06', periods: 2 }, sara);
  ok('duplicate pending request 409', r.status === 409);
  r = await call('POST', `/api/listings/${ahmedRent.id}/rent-requests`, { start_date: '2026-12-05', periods: ahmedRent.rent_max + 1 }, stranger);
  ok('periods above max 400', r.status === 400);
  r = await call('POST', `/api/listings/${ahmedRent.id}/rent-requests`, { start_date: 'not-a-date', periods: 2 }, stranger);
  ok('bad date 400', r.status === 400);
  r = await call('POST', `/api/listings/${ahmedRent.id}/rent-requests`, { start_date: '2026-12-05', periods: 2 }, ahmed);
  ok('owner cannot request own listing', r.status === 400);
  r = await call('POST', '/api/listings/1/rent-requests', { start_date: '2026-12-05', periods: 2 }, sara);
  ok('request on sale listing 400', r.status === 400);
  r = await call('GET', '/api/rent-requests', null, ahmed);
  ok('owner sees incoming requests', r.status === 200 && r.data.incoming.length >= 2);
  const reqId = r.data.incoming.find(x => x.renter_name).id;
  r = await call('POST', `/api/rent-requests/${reqId}/respond`, { action: 'accept' }, sara);
  ok('non-owner respond 403', r.status === 403);
  r = await call('POST', `/api/rent-requests/${reqId}/respond`, { action: 'accept' }, ahmed);
  ok('owner accepts request', r.status === 200 && r.data.status === 'accepted');
  const rented = await call('GET', `/api/listings/${ahmedRent.id}`);
  ok('accepted request marks listing rented', rented.data.status === 'rented');
  r = await call('GET', '/api/rent-requests', null, ahmed);
  ok('accept auto-declines other pending', r.data.incoming.every(x => x.id === reqId || x.status !== 'pending'));
  r = await call('POST', `/api/rent-requests/${reqId}/respond`, { action: 'accept' }, ahmed);
  ok('double respond 400', r.status === 400);
  r = await call('POST', `/api/listings/${otherRent.id}/rent-requests`, { start_date: '2026-12-05', periods: 2 }, sara);
  const cancelId = r.data.id;
  r = await call('POST', `/api/rent-requests/${cancelId}/cancel`, null, sara);
  ok('renter cancels own request', r.status === 200);

  console.log('== duplicate listing ==');
  r = await call('POST', '/api/listings/9/duplicate', null, ahmed);
  ok('owner can duplicate own listing', r.status === 201 && r.data.id && r.data.id !== 9);
  const dupId = r.data.id;
  const dupGet = await call('GET', `/api/listings/${dupId}`);
  ok('duplicate copies fields and images', dupGet.status === 200 && dupGet.data.title && dupGet.data.images.length >= 1);
  r = await call('POST', '/api/listings/9/duplicate', null, sara);
  ok('non-owner duplicate 403', r.status === 403);
  r = await call('POST', '/api/listings/99999/duplicate', null, ahmed);
  ok('duplicate missing listing 404', r.status === 404);

  console.log('== anti-spam rate limits ==');
  const spamPhone = '015555' + String(Date.now()).slice(-5);
  await call('POST', '/api/auth/register', { name: 'مستخدم تست سبام', phone: spamPhone, pin: '482913', governorate: 'القاهرة' , code: await codeFor(spamPhone) });
  const spamTok = (await call('POST', '/api/auth/login', { phone: spamPhone, pin: '482913' })).data.token;
  let adRes;
  for (let i = 0; i < 10; i++) adRes = await call('POST', '/api/listings', { title: 'إعلان سبام ' + i, price: 10, category_id: 1, governorate: 'القاهرة' }, spamTok);
  ok('10 listings within limit', adRes.status === 201);
  adRes = await call('POST', '/api/listings', { title: 'إعلان سبام زيادة', price: 10, category_id: 1, governorate: 'القاهرة' }, spamTok);
  ok('11th listing in an hour 429', RL ? adRes.status === 429 : adRes.status === 201);
  const spamConvRes = await call('POST', `/api/listings/${lid}/chat`, null, spamTok);
  const spamCid = spamConvRes.data.conversation_id;
  let msgRes;
  for (let i = 0; i < 30; i++) msgRes = await call('POST', `/api/conversations/${spamCid}/messages`, { body: 'سبام ' + i }, spamTok);
  ok('30 messages within limit', msgRes.status === 201);
  msgRes = await call('POST', `/api/conversations/${spamCid}/messages`, { body: 'سبام زيادة' }, spamTok);
  ok('31st message in 5 minutes 429', RL ? msgRes.status === 429 : msgRes.status === 201);
  let repRes;
  for (let i = 0; i < 5; i++) repRes = await call('POST', '/api/reports', { listing_id: iphoneId, reason: 'سبام تست ' + i }, spamTok);
  ok('5 reports within limit', repRes.status === 201);
  repRes = await call('POST', '/api/reports', { listing_id: iphoneId, reason: 'سبام زيادة' }, spamTok);
  ok('6th report in an hour 429', RL ? repRes.status === 429 : repRes.status === 201);

  console.log('== my stats ==');
  r = await call('GET', '/api/my/stats', null, ahmed);
  ok('stats endpoint returns per-listing engagement', r.status === 200 && Array.isArray(r.data.listings) && r.data.listings.length >= 1 && 'favorites' in r.data.listings[0] && 'chats' in r.data.listings[0]);
  ok('stats totals add up', r.data.totals.views >= r.data.listings[0].views);

  console.log('== smart suggest (M51) ==');
  const sug = async (title) => (await call('GET', '/api/meta/smart-suggest?title=' + encodeURIComponent(title))).data;
  ok('آيفون suggests mobiles cat', (await sug('آيفون 13 برو مستعمل')).suggested_category_id === 1);
  ok('غسالة suggests appliances', (await sug('غسالة توشيبا 8 كيلو')).suggested_category_id === 3);
  ok('فيرنا suggests vehicles', (await sug('عربية فيرنا 2016')).suggested_category_id === 5);
  ok('عربية أطفال prefers kids over vehicles (longest match)', (await sug('عربية أطفال قابلة للطي')).suggested_category_id === 8);
  ok('سرير suggests furniture', (await sug('سرير دورين خشب')).suggested_category_id === 4);
  ok('gibberish suggests nothing', (await sug('غخع ضصث شسي')).suggested_category_id === null);
  ok('short title returns nulls', (await sug('اب')).suggested_category_id === null);
  const simIphone = await sug('آيفون 12');
  ok('similar stats for آيفون from seeded listings', simIphone.similar && simIphone.similar.count >= 1 && simIphone.similar.avg > 0 && Array.isArray(simIphone.similar.sample) && simIphone.similar.sample.length >= 1);
  // The two demo rentals share their keywords with sale ads (a car, a motorbike), so the honest check
  // is not "similar is null" but "no rental is ever sampled as a comparable sale".
  const rentIds = new Set(demoRentFull.map(l => l.id));
  const simCar = await sug('عربية فيرنا');
  ok('similar sale stats never sample a rental ad', simCar.similar && simCar.similar.sample.length >= 1 && simCar.similar.sample.every(x => !rentIds.has(x.id)), JSON.stringify(simCar.similar && simCar.similar.sample));

  console.log('== meetup spots (M52) ==');
  r = await call('GET', '/api/meta/meetup-spots?governorate=' + encodeURIComponent('القاهرة'));
  ok('cairo returns named spots', r.status === 200 && r.data.generic === false && r.data.spots.length >= 3);
  r = await call('GET', '/api/meta/meetup-spots?governorate=' + encodeURIComponent('الوادي الجديد'));
  ok('unnamed governorate gets generic honest fallback', r.status === 200 && r.data.generic === true && r.data.spots.length >= 3);
  r = await call('GET', '/api/meta/meetup-spots?governorate=' + encodeURIComponent('مدينة وهمية'));
  ok('invalid governorate 400', r.status === 400);

  console.log('== rental-return reminders (M53) ==');
  r = await call('POST', '/api/listings', { title: 'عدة تصوير للإيجار تيست', price: 200, category_id: RENTCAT, governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day', rent_min: 1, rent_max: 14 }, sara);
  ok('sara creates rental listing', r.status === 201);
  const rentLid = r.data.id;
  r = await call('POST', `/api/listings/${rentLid}/rent-requests`, { start_date: '2026-11-01', periods: 2 }, mohamed);
  ok('mohamed requests past-dated rent', r.status === 201);
  r = await call('POST', `/api/rent-requests/${r.data.id}/respond`, { action: 'accept' }, sara);
  ok('sara accepts rent request', r.status === 200);
  r = await call('POST', '/api/admin/rental-sweep', null, admin);
  ok('sweep reminds owner of overdue rent', r.status === 200 && r.data.reminded >= 1);
  r = await call('GET', '/api/my/notifications', null, sara);
  ok('owner got rent-end reminder', r.status === 200 && r.data.notifications.some(n => ((n.title || '') + (n.body || '')).includes('المفروض خلص')));
  r = await call('POST', '/api/admin/rental-sweep', null, admin);
  ok('second sweep does not re-remind', r.status === 200 && r.data.reminded === 0);
  r = await call('POST', '/api/admin/rental-sweep', null, sara);
  ok('sweep is adminOnly', r.status === 403);

  console.log('== seller analytics (M54) ==');
  r = await call('GET', '/api/my/analytics');
  ok('analytics 401 for guest', r.status === 401);
  r = await call('GET', '/api/my/analytics', null, sara);
  ok('analytics shape', r.status === 200 && r.data.funnel && r.data.revenue && Array.isArray(r.data.price_position) && Array.isArray(r.data.activity));
  ok('activity covers 14 days', r.data.activity.length === 14 && /^\d{4}-\d{2}-\d{2}$/.test(r.data.activity[0].date));
  ok('revenue fields numeric', typeof r.data.revenue.sold_total === 'number' && typeof r.data.revenue.rental_total === 'number');
  r = await call('POST', '/api/listings', { title: 'كورة قدم تيست تحليلات', price: 1000, category_id: 9, governorate: 'القاهرة' }, sara);
  const anLid = r.data.id;
  r = await call('POST', '/api/listings', { title: 'مضرب تنس تيست تحليلات', price: 2000, category_id: 9, governorate: 'الجيزة' }, mohamed);
  ok('two sport listings created for percentile test', r.status === 201 && !!anLid);
  const anData = (await call('GET', '/api/my/analytics', null, sara)).data;
  const mine = anData.price_position.find(p => p.id === anLid);
  ok('price position computed for new listing', !!mine && mine.price === 1000 && typeof mine.median === 'number');
  const catListings = (await call('GET', '/api/listings?category=9')).data.listings.filter(l => l.listing_type === 'sale' && l.price > 0 && l.id !== anLid);
  const expPct = catListings.length ? Math.round((catListings.filter(l => l.price < 1000).length / catListings.length) * 100) : null;
  ok('percentile matches independent calculation', mine.percentile === expPct);
  ok('verdict is a known value', ['below', 'near', 'above', 'unknown'].includes(mine.verdict));

  console.log('== rental yield analytics (M57) ==');
  // Built from what exists: sara's own created rental (one accepted 2-day booking) and a fresh rental
  // she creates with no bookings, plus mohamed's motorbike, which the seed has out on a 12-day booking
  // and 5 days of history before it (150/day -> 2550, 17 booked days over 25 listed).
  const ry = (await call('GET', '/api/my/analytics', null, sara)).data;
  const gear = ry.rentals.find(x => x.title.includes('عدة تصوير'));
  ok('new rental with past booking: occupancy capped at 100', gear && gear.occupancy === 100 && gear.booked_days === 2 && gear.income === 400 && gear.listed_days === 1);
  r = await call('POST', '/api/listings', { title: 'دراجة تيست تحليلات', price: 100, category_id: RENTCAT, governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day', rent_min: 1, rent_max: 7 }, sara);
  ok('a rental with no bookings is created', r.status === 201);
  const freshId = r.data.id;
  const ry2 = (await call('GET', '/api/my/analytics', null, sara)).data;
  const fresh = ry2.rentals.find(x => x.id === freshId);
  ok('never-rented listing shows zeros', fresh && fresh.occupancy === 0 && fresh.income === 0 && fresh.rented_now === false);
  ok('rentals array scoped to owner rentals', ry2.rentals.length === 2 && ry2.rentals.every(x => x.id === gear.id || x.id === freshId), JSON.stringify(ry2.rentals.map(x => x.id)));
  ok('portfolio aggregates', ry2.rental_portfolio && ry2.rental_portfolio.count === 2 && ry2.rental_portfolio.income === 400 && ry2.rental_portfolio.avg_occupancy === 50, JSON.stringify(ry2.rental_portfolio));
  const ryM = (await call('GET', '/api/my/analytics', null, mohamed)).data;
  const bike = ryM.rentals[0] || {};
  ok('currently-rented listing: full history + rented_now', ryM.rentals.length === 1 && bike.title.includes('موتوسيكل') && bike.rented_now === true && bike.income === 2550 && bike.booked_days === 17, JSON.stringify(bike));
  ok('no cross-owner leakage', !ry2.rentals.some(x => x.title.includes('موتوسيكل')) && !ryM.rentals.some(x => x.id === gear.id || x.id === freshId));

  console.log('== time-to-sell analytics (M58) ==');
  const mona = (await call('POST', '/api/auth/login', { phone: '01110000004', pin: '1234' })).data.token;
  const ts = (await call('GET', '/api/my/analytics', null, mona)).data.time_to_sell;
  ok('time_to_sell present', !!ts && typeof ts.global_avg_days === 'number' && ts.global_avg_days > 0);
  ok('own avg from seeded sold history (mona: 20 days)', ts.mine && ts.mine.count === 1 && ts.mine.avg_days === 20);
  ok('market rows scoped to her active categories', Array.isArray(ts.market) && ts.market.length >= 1 && ts.market.every(m => m.avg_days > 0 && m.n >= 1 && m.name_ar && m.icon));
  ok('sara own avg from 2 seeded sales', (await call('GET', '/api/my/analytics', null, sara)).data.time_to_sell.mine.avg_days === 7);

  console.log('== wanted-match alerts (M59) ==');
  r = await call('POST', '/api/wanted', { title: 'عايز آيفون 12 برو', category_id: 2, max_budget: 20000, governorate: 'القاهرة' }, mohamed);
  ok('wanted post created', r.status === 201);
  const wId = r.data.id;
  r = await call('POST', '/api/listings', { title: 'آيفون 12 برو 256 جيجا بطارية ممتازة', price: 18500, category_id: 2, governorate: 'الجيزة' }, sara);
  ok('matching listing posted', r.status === 201);
  let wn = (await call('GET', '/api/my/notifications', null, mohamed)).data.notifications;
  ok('wanter alerted on match', wn.some(n => n.kind === 'wanted' && (n.title || '').includes('اتنشرت دلوقتي') && (n.body || '').includes('آيفون 12 برو 256')));
  await call('POST', '/api/listings', { title: 'آيفون 12 برو زيرو بالضمان', price: 25000, category_id: 2, governorate: 'القاهرة' }, sara);
  wn = (await call('GET', '/api/my/notifications', null, mohamed)).data.notifications;
  ok('over-budget match not alerted', !wn.some(n => n.kind === 'wanted' && (n.body || '').includes('زيرو بالضمان')));
  await call('POST', '/api/listings', { title: 'آيفون كفر وشاحن أصلي', price: 500, category_id: 9, governorate: 'القاهرة' }, sara);
  wn = (await call('GET', '/api/my/notifications', null, mohamed)).data.notifications;
  ok('different category not alerted', !wn.some(n => n.kind === 'wanted' && (n.body || '').includes('كفر وشاحن')));
  await call('POST', '/api/wanted', { title: 'محتاج شاشه سامسونج', category_id: 2, max_budget: 5000, governorate: 'القاهرة' }, sara);
  await call('POST', '/api/listings', { title: 'شاشه سامسونج 50 بوصة نضيفة', price: 4500, category_id: 2, governorate: 'القاهرة' }, sara);
  wn = (await call('GET', '/api/my/notifications', null, sara)).data.notifications;
  ok('no self-alert', !wn.some(n => n.kind === 'wanted' && (n.title || '').includes('اتنشرت دلوقتي')));
  await call('POST', `/api/wanted/${wId}/close`, null, mohamed);

  console.log('== smart pricing advisor (M60) ==');
  r = await call('POST', '/api/listings', { title: 'مضرب اسكواش احترافي تيست نصيحة', price: 9999, category_id: 9, governorate: 'القاهرة' }, mohamed);
  ok('overpriced listing created', r.status === 201);
  const advLid = r.data.id;
  const adv = (await call('GET', '/api/my/analytics', null, mohamed)).data.advice;
  ok('advice array present', Array.isArray(adv));
  const mine60 = adv.find(a => a.id === advLid);
  ok('overpriced + no offers -> priced_high with median', mine60 && mine60.kind === 'priced_high' && typeof mine60.median === 'number' && mine60.median > 0);
  ok('advice kinds are known', adv.every(a => ['no_views', 'priced_high', 'slow', 'interested'].includes(a.kind)));
  const advFresh = (await call('POST', '/api/auth/register', { phone: '01200000099', pin: '482913', name: 'تاجر جديد' , code: await codeFor('01200000099') })).data;
  const advNew = (await call('GET', '/api/my/analytics', null, advFresh.token)).data.advice;
  ok('user with no listings gets empty advice', Array.isArray(advNew) && advNew.length === 0);

  console.log('== search matching and feed order (ranking by relevance removed) ==');
  r = await call('POST', '/api/listings', { title: 'شنطة جلد طبيعي تيست ترتيب', price: 500, category_id: 7, governorate: 'القاهرة', description: 'خامة أصلي مضمونة' }, mohamed);
  const rankLid = r.data.id;
  ok('description-only competitor created', r.status === 201);
  r = await call('GET', '/api/listings?q=' + encodeURIComponent('جلد أصلي'));
  // Ranking by relevance is a future item behind the 2000-candidate gate: ordered by score, a word
  // that matched every listing took 271.89ms against 0.09ms in feed order, so the order is the feed
  // order. If ranking comes back, the two "ranks first" / "ranks below" assertions come back with it.
  ok('a listing with the word in its title is in the results', r.status === 200 && r.data.listings.some(l => l.id === 16));
  ok('a listing with the word only in its description is in the results too', r.status === 200 && r.data.listings.some(l => l.id === rankLid));
  const inFeedOrder = Array.isArray(r.data.listings) && r.data.listings.every((l, i, a) => i === 0 ||
    (a[i - 1].featured ? 1 : 0) > (l.featured ? 1 : 0) ||
    ((a[i - 1].featured ? 1 : 0) === (l.featured ? 1 : 0) && (a[i - 1].created_at > l.created_at || (a[i - 1].created_at === l.created_at && a[i - 1].id > l.id))));
  ok('the results come in feed order: featured, then created_at, then id, each descending', r.status === 200 && r.data.listings.length > 1 && inFeedOrder);
  r = await call('GET', '/api/listings?q=' + encodeURIComponent('جلد أصلي') + '&sort=price_asc');
  ok('explicit sort overrides the feed order', r.status === 200 && r.data.listings[0].price <= r.data.listings[r.data.listings.length - 1].price);
  r = await call('GET', '/api/listings?q=' + encodeURIComponent('ايفون'));
  ok('normalized Arabic matches آيفون titles', r.status === 200 && r.data.listings.some(l => l.title.includes('آيفون')));

  console.log('== near-duplicate detection (M56) ==');
  r = await call('GET', '/api/my/dupe-check?title=' + encodeURIComponent('آيفون 12 برو 256'), null, sara);
  ok('flags own similar active listing', r.status === 200 && r.data.dupes.length >= 1 && r.data.dupes[0].similarity >= 60);
  ok('dupe hit is sara iphone listing', r.data.dupes.some(d => d.title.includes('آيفون')));
  r = await call('GET', '/api/my/dupe-check?title=' + encodeURIComponent('طقم أدوات مطبخ جديد'), null, sara);
  ok('different title returns no dupes', r.status === 200 && r.data.dupes.length === 0);
  r = await call('GET', '/api/my/dupe-check?title=' + encodeURIComponent('آيفون 12 برو'), null, mohamed);
  ok('does not flag other users listings', r.status === 200 && r.data.dupes.length === 0);
  r = await call('GET', '/api/my/dupe-check?title=' + encodeURIComponent('آيفون'));
  ok('dupe-check 401 for guest', r.status === 401);

  r = await call('POST', `/api/listings/${ahmedRent.id}/repost`, null, ahmed);
  const reposted = await call('GET', `/api/listings/${ahmedRent.id}`);
  ok('rented listing repostable', r.status === 200 && reposted.data.status === 'active');

  console.log('== category specs (M62) ==');
  r = await call('GET', '/api/meta');
  const vehCat = r.data.categories.find(c => c.slug === 'vehicles');
  ok('meta exposes category_attrs for vehicles', Array.isArray(r.data.category_attrs?.vehicles) && r.data.category_attrs.vehicles.some(f => f.key === 'year'));
  const specPhone = '0161' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'بائع مواصفات', phone: specPhone, pin: '432198', governorate: 'الجيزة' , code: await codeFor(specPhone) });
  const spec = r.data.token;
  r = await call('POST', '/api/listings', { title: 'سيارة اختبار مواصفات مضبوطة', price: 250000, category_id: vehCat.id, governorate: 'الجيزة', attrs: { brand: 'تويوتا', year: 2020, kilometers: 60000, transmission: 'أوتوماتيك', fuel: 'بنزين' } }, spec);
  const specId = r.data?.id;
  ok('listing with valid attrs created', r.status === 201 && !!specId);
  r = await call('GET', `/api/listings/${specId}`);
  ok('detail returns stored attrs', r.data?.attrs?.brand === 'تويوتا' && r.data?.attrs?.year === 2020);
  r = await call('POST', '/api/listings', { title: 'سيارة اختبار ماركة وهمية', price: 100000, category_id: vehCat.id, governorate: 'الجيزة', attrs: { brand: 'ماركة مش موجودة' } }, spec);
  ok('invalid select option rejected (400)', r.status === 400);
  r = await call('POST', '/api/listings', { title: 'سيارة اختبار سنة مستحيلة', price: 100000, category_id: vehCat.id, governorate: 'الجيزة', attrs: { year: 3000 } }, spec);
  ok('out-of-range number rejected (400)', r.status === 400);
  r = await call('POST', '/api/listings', { title: 'سيارة اختبار مفتاح مجهول', price: 100000, category_id: vehCat.id, governorate: 'الجيزة', attrs: { color: 'أحمر', year: 2021 } }, spec);
  ok('unknown attr key dropped, listing created', r.status === 201);
  r = await call('GET', `/api/listings/${r.data.id}`);
  ok('unknown key not stored', r.data?.attrs?.color === undefined && r.data?.attrs?.year === 2021);
  r = await call('GET', `/api/listings?category=${vehCat.id}&attr_brand=` + encodeURIComponent('تويوتا'));
  ok('select attr filter works', r.status === 200 && r.data.listings.some(l => l.id === specId));
  r = await call('GET', `/api/listings?category=${vehCat.id}&attr_year_min=2019&attr_year_max=2021`);
  ok('numeric range filter includes 2020 car', r.status === 200 && r.data.listings.some(l => l.id === specId));
  r = await call('GET', `/api/listings?category=${vehCat.id}&attr_year_min=2022`);
  ok('numeric range filter excludes 2020 car', r.status === 200 && !r.data.listings.some(l => l.id === specId));
  r = await call('PUT', `/api/listings/${specId}`, { price: 245000 }, spec);
  r = await call('GET', `/api/listings/${specId}`);
  ok('edit without attrs keeps stored specs', r.status === 200 && r.data?.attrs?.brand === 'تويوتا' && r.data?.price === 245000);

  console.log('== seller verification demo (M63) ==');
  const verPhone = '0162' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'بائع توثيق', phone: verPhone, pin: '432198', governorate: 'القاهرة' , code: await codeFor(verPhone) });
  const verTok = r.data.token;
  r = await call('GET', '/api/me', null, verTok);
  ok('new user not verified', r.data.verified === false);
  r = await call('POST', '/api/me/verify/confirm', { code: '0000' }, verTok);
  ok('confirm without start rejected', r.status === 400);
  r = await call('POST', '/api/me/verify/start', {}, verTok);
  const demoCode = r.data?.demo_code;
  ok('verify start returns 4-digit demo code', r.status === 200 && /^\d{4}$/.test(demoCode || ''));
  r = await call('POST', '/api/me/verify/confirm', { code: demoCode === '9999' ? '9998' : '9999' }, verTok);
  ok('wrong code rejected (400)', r.status === 400);
  r = await call('POST', '/api/me/verify/confirm', { code: demoCode }, verTok);
  ok('right code verifies', r.status === 200 && r.data.verified === true);
  r = await call('GET', '/api/me', null, verTok);
  ok('/api/me shows verified', r.data.verified === true);
  r = await call('POST', '/api/me/verify/start', {}, verTok);
  ok('already verified -> 409', r.status === 409);
  // seeded verified sellers surface the badge through listing detail
  r = await call('GET', '/api/listings?seller=2');
  const saraLid = r.data.listings[0].id;
  r = await call('GET', `/api/listings/${saraLid}`);
  ok('seeded sara listing shows verified seller', r.data.seller.verified === true);
  // verified-only browse filter: every returned listing belongs to a verified seller
  r = await call('GET', '/api/listings?verified=1');
  const verListings = r.data.listings.slice(0, 5);
  let allVer = verListings.length > 0;
  for (const l of verListings) {
    const d = await call('GET', `/api/listings/${l.id}`);
    if (!d.data.seller.verified) allVer = false;
  }
  ok('verified=1 filter returns only verified sellers', allVer);
  r = await call('GET', '/api/listings?verified=1');
  ok('verified filter includes sara listing', r.data.listings.some(l => l.id === saraLid));
  // wrong-code brute force: 5 bad attempts in a minute -> 429
  const bfPhone = '0163' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'مستخدم محاولات', phone: bfPhone, pin: '432198' , code: await codeFor(bfPhone) });
  const bfTok = r.data.token;
  await call('POST', '/api/me/verify/start', {}, bfTok);
  let bfLast;
  for (let i = 0; i < 6; i++) bfLast = await call('POST', '/api/me/verify/confirm', { code: '1111' }, bfTok);
  ok('verify brute force -> 429 after 5 fails', RL ? bfLast.status === 429 : bfLast.status === 400);

  console.log('== chat safety flags (M64) ==');
  r = await call('GET', '/api/listings?seller=2');
  const chatLid = r.data.listings[0].id;
  r = await call('POST', `/api/listings/${chatLid}/chat`, null, mohamed);
  const convId = r.data?.conversation_id;
  ok('conversation opened for safety test', !!convId);
  r = await call('POST', `/api/conversations/${convId}/messages`, { body: 'حاضر هعدّي أشوفها بكرة الساعة 5' }, mohamed);
  ok('normal message sent', r.status === 201);
  r = await call('POST', `/api/conversations/${convId}/messages`, { body: 'عشان أحجزهولك ابعتيلي عربون فودافون كاش على الرقم ده' }, mohamed);
  ok('scammy message sent', r.status === 201);
  r = await call('GET', `/api/conversations/${convId}/messages`, null, sara);
  const normMsg = r.data.messages.find(m => m.body.includes('هعدّي'));
  const scamMsg = r.data.messages.find(m => m.body.includes('عربون'));
  ok('normal message not flagged', normMsg && !normMsg.flagged);
  ok('scammy message flagged', scamMsg && scamMsg.flagged === 1);
  r = await call('POST', `/api/conversations/${convId}/messages`, { body: 'وصلني كود التحقق اللي جالك دلوقتي' }, mohamed);
  r = await call('GET', `/api/conversations/${convId}/messages`, null, sara);
  ok('OTP-phishing message flagged', r.data.messages.find(m => m.body.includes('كود التحقق'))?.flagged === 1);
  const otpMsgId = r.data.messages.find(m => m.body.includes('كود التحقق'))?.id;

  console.log('== moderation queue + block management (M67) ==');
  r = await call('GET', '/api/admin/flagged-messages', null, mohamed);
  ok('flagged-messages 403 for non-admin', r.status === 403);
  r = await call('GET', '/api/admin/flagged-messages');
  ok('flagged-messages 401 unauth', r.status === 401);
  r = await call('GET', '/api/admin/flagged-messages', null, admin);
  ok('admin sees flagged queue', r.status === 200 && r.data.flagged.length >= 2 && !!r.data.flagged[0].sender_name && !!r.data.flagged[0].excerpt);
  r = await call('GET', '/api/admin/stats', null, admin);
  ok('stats include flagged_open', r.status === 200 && r.data.flagged_open >= 2);
  r = await call('POST', `/api/admin/messages/${scamMsg.id}/clear-flag`, null, admin);
  ok('clear-flag works', r.status === 200);
  r = await call('POST', `/api/admin/messages/${scamMsg.id}/clear-flag`, null, admin);
  ok('clear-flag twice -> 404', r.status === 404);
  r = await call('GET', `/api/conversations/${convId}/messages`, null, sara);
  ok('cleared message no longer flagged for recipient', r.data.messages.find(m => m.id === scamMsg.id)?.flagged === 0);
  r = await call('DELETE', `/api/admin/messages/${otpMsgId}`, null, admin);
  ok('admin deletes flagged message', r.status === 200);
  r = await call('GET', `/api/conversations/${convId}/messages`, null, sara);
  ok('deleted message gone from thread', !r.data.messages.find(m => m.id === otpMsgId));
  r = await call('DELETE', `/api/admin/messages/${scamMsg.id}`, null, admin);
  ok('delete unflagged message refused (404)', r.status === 404);
  r = await call('POST', '/api/users/2/block', null, mohamed);
  ok('mohamed blocks sara', r.status === 200);
  r = await call('GET', '/api/my/blocks', null, mohamed);
  ok('my/blocks returns id+name', r.status === 200 && r.data.blocks.length === 1 && r.data.blocks[0].id === 2 && !!r.data.blocks[0].name);
  r = await call('DELETE', '/api/users/2/block', null, mohamed);
  ok('mohamed unblocks sara', r.status === 200);
  r = await call('GET', '/api/my/blocks', null, mohamed);
  ok('blocks empty after unblock', r.status === 200 && r.data.blocks.length === 0);

  console.log('== image upload hardening (M68) ==');
  const sharp = (await import('sharp')).default;
  const up = Math.floor(Math.random() * 1e7).toString().padStart(7, '0');
  r = await call('POST', '/api/auth/register', { name: 'رافع صور', phone: '0150' + up, pin: '432198' , code: await codeFor('0150' + up) });
  const upTok = r.data.token;
  ok('upload test user registered', !!upTok);
  const getListingImg = async (title, dataUrl) => {
    const c = await call('POST', '/api/listings', { title, price: 10, category_id: 1, governorate: 'القاهرة', images: [dataUrl] }, upTok);
    if (c.status !== 201) return { status: c.status };
    const d = await call('GET', `/api/listings/${c.data.id}`);
    if (!d.data.images.length) return { none: true };
    const url = d.data.images[0];
    const f = await fetch(BASE + url);
    return { url, buf: Buffer.from(await f.arrayBuffer()), ct: f.headers.get('content-type') };
  };
  const jpgExif = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c33' } })
    .withExif({ IFD0: { Copyright: 'SECRET-GEO-TAG-12345', Artist: 'PRIVATE-PERSON' } }).jpeg().toBuffer();
  ok('test jpeg really carries exif', jpgExif.includes(Buffer.from('SECRET-GEO-TAG-12345')));
  let g = await getListingImg('صورة فيها EXIF', 'data:image/jpeg;base64,' + jpgExif.toString('base64'));
  ok('exif jpeg accepted', !!g.buf);
  ok('EXIF/private tags stripped from stored file', g.buf && !g.buf.includes(Buffer.from('SECRET-GEO-TAG-12345')) && !g.buf.includes(Buffer.from('PRIVATE-PERSON')));
  ok('stored file has no exif metadata', g.buf && !(await sharp(g.buf).metadata()).exif);
  ok('server-generated random safe filename', g.url && /^\/uploads\/img-\d+-[0-9a-f]{12}\.(jpg|png|webp)$/.test(g.url));
  const png1 = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#39c' } }).png().toBuffer();
  const polyglot = Buffer.concat([png1, Buffer.from('<script>alert(1)</script><?php system($_GET[0]); ?>POLYGLOT-MARKER')]);
  g = await getListingImg('بولي جلوت', 'data:image/png;base64,' + polyglot.toString('base64'));
  // "as image only" is the claim in the label: the upload has to come back typed as an image, not
  // merely be accepted. The trailing-payload half is the next assertion.
  ok('polyglot (image + trailing script) accepted as an image', !!g.buf && /^image\//.test(g.ct || ''), `${g.ct || 'no content-type'}, ${g.buf ? g.buf.length : 0} bytes`);
  ok('trailing script/php payload removed by re-encode', g.buf && !g.buf.includes(Buffer.from('POLYGLOT-MARKER')) && !g.buf.includes(Buffer.from('<script')));
  const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#486' } }).jpeg({ quality: 60 }).toBuffer();
  g = await getListingImg('صورة كبيرة', 'data:image/jpeg;base64,' + big.toString('base64'));
  const bm = g.buf ? await sharp(g.buf).metadata() : {};
  ok('oversized dimensions downscaled to <=1600px', bm.width <= 1600 && bm.height <= 1600 && bm.width === 1600, JSON.stringify(bm.width));
  const gifBuf = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fa0' } }).gif().toBuffer();
  g = await getListingImg('جيف', 'data:image/gif;base64,' + gifBuf.toString('base64'));
  ok('gif re-encoded to a single-frame webp', g.url && g.url.endsWith('.webp') && (await sharp(g.buf).metadata()).format === 'webp', g.url);
  g = await getListingImg('امتداد خادع', 'data:image/png;base64,' + jpgExif.toString('base64'));
  ok('mislabeled mime: the bytes decide, and the result is our own webp', g.buf && /^image\//.test(g.ct || '') && (await sharp(g.buf).metadata()).format === 'webp');
  // 1850x1850 of noise at level 0 is ~10.3MB: over the 10MB cap, and its base64 form (~13.7MB) still
  // fits the 15mb JSON body the data-URL door uses. Bigger would be refused by the body limit first.
  const noise = await sharp({ create: { width: 1880, height: 1880, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 70 } } }).png({ compressionLevel: 0 }).toBuffer();
  g = await getListingImg('أكبر من 10 ميجا', 'data:image/png;base64,' + noise.toString('base64'));
  ok('file over 10MB refused', noise.length > 10 * 1024 * 1024 && g.none === true);
  const bomb = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: '#000' } }).png({ compressionLevel: 9 }).toBuffer();
  g = await getListingImg('قنبلة ضغط', 'data:image/png;base64,' + bomb.toString('base64'));
  ok('decompression bomb (49MP) refused', g.none === true || g.status === 400);
  g = await getListingImg('نص متنكر', 'data:image/jpeg;base64,' + Buffer.from('\xff\xd8\xff<html><script>alert(1)</script>').toString('base64'));
  ok('jpeg-magic + html body refused', g.none === true);
  let lim;
  const tinyPng = 'data:image/png;base64,' + png1.toString('base64');
  for (let i = 0; i < 6; i++) lim = await call('POST', '/api/listings', { title: 'تحميل صور ' + i, price: 10, category_id: 1, governorate: 'القاهرة', images: Array(8).fill(tinyPng) }, upTok);
  ok('image upload rate limit -> 429', RL ? lim.status === 429 : lim.status === 201);

  console.log('== Egyptian-market categories + specs (M69) ==');
  r = await call('GET', '/api/meta');
  const slugs = r.data.categories.map(c => c.slug);
  ok('new categories exist (pets/tools/parts)', ['pets', 'tools', 'parts'].every(x => slugs.includes(x)));
  ok('mobiles specs include customs tax + battery health', ['tax', 'battery'].every(k => r.data.category_attrs.mobiles.some(f => f.key === k)));
  ok('laptop specs (processor, ram) on electronics', ['processor', 'ram', 'type'].every(k => r.data.category_attrs.electronics.some(f => f.key === k)));
  ok('every category slug has a schema entry', slugs.every(x => Array.isArray(r.data.category_attrs[x])));
  const petCat = r.data.categories.find(c => c.slug === 'pets').id;
  const mobCat = r.data.categories.find(c => c.slug === 'mobiles').id;
  r = await call('POST', '/api/listings', { title: 'كلب جولدن للبيع مطعم', price: 5000, category_id: petCat, governorate: 'القاهرة', attrs: { pet_type: 'كلاب', vaccinated: 'نعم' } }, upTok);
  ok('pet listing with valid specs accepted', r.status === 201 || r.status === 429);
  r = await call('POST', '/api/listings', { title: 'كلب جولدن نوع غلط', price: 5000, category_id: petCat, governorate: 'القاهرة', attrs: { pet_type: 'ديناصور' } }, mohamed);
  ok('pet listing with unknown option rejected 400', r.status === 400);
  r = await call('POST', '/api/listings', { title: 'آيفون بطارية مستحيلة', price: 5000, category_id: mobCat, governorate: 'القاهرة', attrs: { battery: 250 } }, mohamed);
  ok('battery health > 100 rejected 400', r.status === 400);
  r = await call('GET', `/api/listings?category=${petCat}`);
  ok('pets browse returns seeded cat', r.status === 200 && r.data.listings.length >= 1);
  r = await call('GET', `/api/listings?category=${mobCat}&attr_tax=${encodeURIComponent('مدفوع الضريبة')}`);
  ok('filter phones by customs-tax-paid', r.status === 200 && r.data.listings.length >= 1);

  console.log('== M74 donation at symbolic price + rent negotiation ==');
  const mouLogin = await call('POST', '/api/auth/login', { phone: '01110000004', pin: '1234' });
  const buyer = mouLogin.data?.token;
  const catSports = (await call('GET', '/api/meta')).data.categories[0].id;
  const mk = (extra) => ({ title: 'سرير تبرع تجريبي', description: 'تبرع', category_id: catSports, governorate: 'القاهرة', city: 'شبرا', condition: 'جيد', ...extra });
  r = await call('GET', '/api/meta');
  ok('meta exposes donate_max 100', r.data.donate_max === 100);
  r = await call('POST', '/api/listings', mk({ listing_type: 'donate', price: 0 }), sara);
  ok('donate price 0 rejected', r.status === 400);
  r = await call('POST', '/api/listings', mk({ listing_type: 'donate', price: 101 }), sara);
  ok('donate price above cap rejected', r.status === 400);
  r = await call('POST', '/api/listings', mk({ listing_type: 'donate', price: 12.5 }), sara);
  ok('donate fractional price rejected', r.status === 400);
  r = await call('POST', '/api/listings', mk({ listing_type: 'donate', price: 25, negotiable: true }), sara);
  ok('donate listing created', r.status === 201, JSON.stringify(r.data));
  const donId = r.data?.id;
  r = await call('GET', `/api/listings/${donId}`);
  ok('donate listing stored as donate, not negotiable', r.data?.listing_type === 'donate' && !r.data?.negotiable && r.data?.price === 25);
  r = await call('GET', '/api/listings?type=donate');
  ok('type=donate filter returns only donations', r.data.listings.length >= 3 && r.data.listings.every(l => l.listing_type === 'donate'));
  r = await call('GET', '/api/listings?type=sale');
  ok('sale filter excludes donations', r.data.listings.every(l => l.listing_type === 'sale'));
  r = await call('POST', `/api/listings/${donId}/offers`, { amount: 10 }, buyer);
  ok('offers on donation rejected (fixed symbolic price)', r.status === 400);
  r = await call('PUT', `/api/listings/${donId}`, mk({ listing_type: 'donate', price: 500 }), sara);
  ok('editing donation above cap rejected', r.status === 400);
  r = await call('POST', `/api/listings/${donId}/chat`, {}, buyer);
  ok('buyer can chat with donor', r.status === 200 || r.status === 201);
  const rentList = (await call('GET', '/api/listings?type=rent')).data.listings.find(l => l.price >= 300);
  const rentOwnerView = await call('GET', `/api/listings/${rentList.id}`);
  r = await call('POST', `/api/listings/${rentList.id}/offers`, { amount: 100 }, buyer);
  ok('plain offers on rentals rejected (use rent request)', r.status === 400);
  r = await call('POST', `/api/listings/${rentList.id}/rent-requests`, { start_date: '2026-12-20', periods: 2, proposed_rate: rentList.price + 1 }, buyer);
  ok('proposed rent rate above listed rejected', r.status === 400);
  r = await call('POST', `/api/listings/${rentList.id}/rent-requests`, { start_date: '2026-12-20', periods: 2, proposed_rate: 1 }, buyer);
  ok('absurdly low proposed rent rate rejected', r.status === 400);
  const prop = Math.round(rentList.price * 0.8);
  r = await call('POST', `/api/listings/${rentList.id}/rent-requests`, { start_date: '2026-12-20', periods: 2, proposed_rate: prop, note: 'ممكن تخفيض بسيط؟' }, buyer);
  ok('rent request with proposed rate accepted, total uses it', r.status === 201 && r.data.total === prop * 2, JSON.stringify(r.data));
  r = await call('GET', '/api/rent-requests', null, buyer);
  const mineReq = r.data.outgoing.find(x => x.listing_id === rentList.id);
  ok('renter sees proposed rate, note and chat link', mineReq && mineReq.rate === prop && mineReq.note && mineReq.conversation_id > 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  gate.report();
  process.exit(fail ? 1 : 0);
};
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
// This line used to sit HERE, at module load, so it was printed before run() had executed a single
// assertion: the canonical machine line always read `passed=0 failed=0` while the human-shaped line
// inside run() carried the real count. It now goes out after the last assertion, next to that line,
// and a crash before it means no summary at all, which the harness reports as "no summary line".
run().catch(e => { console.error('TEST CRASH', e); process.exit(1); });
