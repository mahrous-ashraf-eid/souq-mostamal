// Souq red-team probe. Start the server on a throwaway DB first:

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', null, 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };

//   SOUQ_DB=/tmp/x.db PORT=3799 node server/seed.js --force; SOUQ_DB=/tmp/x.db PORT=3799 node server/index.js &
//   node tests/redteam-souq.mjs
const B = process.env.BASE || 'http://localhost:3799';
const holes = [], seen = [];
const rec = (n, ok, note = '') => { seen.push(n); console.log((ok ? 'BLOCKED ' : 'HOLE    ') + n + (note !== '' ? ' -> ' + note : '')); if (!ok) holes.push(n); };
const call = async (p, tok, m = 'GET', b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; const t = await r.text(); try { j = JSON.parse(t); } catch {} return { s: r.status, j, t }; };
let n = 0; const reg = async (name) => { const phone = '010' + String(70000000 + (Date.now() % 1e7) + (n++)).slice(0, 8); const r = await call('/api/auth/register', null, 'POST', { name, phone, pin: '482916' , code: await codeFor(phone) }); return { tok: r.j.token, id: r.j.user.id, phone }; };
const meta = (await call('/api/meta')).j; const cat = meta.categories[0].id;
const mk = async (u, extra = {}) => (await call('/api/listings', u.tok, 'POST', { title: 'اختبار سلعة', price: 1000, category_id: cat, condition: 'جيد', governorate: 'القاهرة', ...extra })).j.id;
const A = await reg('بائع'), Bu = await reg('مشتري'), C = await reg('دخيل'), D = await reg('مشرف-وهمي');
const L = await mk(A); rec('listing created', !!L);
let r, r2;
// price abuse
for (const [nm, price] of [['negative price', -5], ['price Infinity (1e999)', '1e999'], ['price above cap', 1e12], ['price text', 'free']]) { r = await call('/api/listings', A.tok, 'POST', { title: 'سلعة سعرها غلط', price, category_id: cat }); rec('listing with ' + nm, r.s === 400, r.s); }
r = await call('/api/listings', A.tok, 'POST', { title: 'x', price: 10, category_id: cat }); rec('listing title too short', r.s === 400, r.s);
r = await call('/api/listings', A.tok, 'POST', { title: 'سلعة عنوان طويل'.repeat(30), price: 10, category_id: cat }); rec('listing title too long', r.s === 400, r.s);
// authorization (IDOR)
for (const [m, p, b] of [['PUT', `/api/listings/${L}`, { title: 'مخترق' }], ['DELETE', `/api/listings/${L}`], ['POST', `/api/listings/${L}/sold`], ['POST', `/api/listings/${L}/feature`], ['POST', `/api/listings/${L}/repost`]]) { r = await call(p, C.tok, m, b); rec(`stranger ${m} ${p}`, r.s === 403, r.s); }
for (const p of ['/api/admin/stats', '/api/admin/reports', '/api/admin/users', '/api/admin/flagged-messages', '/api/admin/listings']) { r = await call(p, C.tok); rec('normal user GET ' + p, r.s === 403, r.s); r = await call(p); rec('anonymous GET ' + p, r.s === 401, r.s); }
for (const [p, b] of [['/api/admin/settings', { store_name: 'hacked' }], [`/api/admin/listings/${L}/status`, { status: 'hidden' }], ['/api/admin/reports/1/resolve', {}]]) { r = await call(p, C.tok, 'POST', b); rec('normal user POST ' + p, r.s === 403, r.s); }
r = await call('/api/me', C.tok, 'PUT', { hide_activity: true, is_admin: 1 }); const me = (await call('/api/me', C.tok)).j; rec('mass-assignment is_admin via PUT /api/me', !me.is_admin, 'is_admin=' + me.is_admin);
r = await call('/api/auth/register', null, 'POST', { name: 'hack', phone: '01099999999', pin: '1234', is_admin: 1 , code: await codeFor('01099999999') }); rec('mass-assignment is_admin via register', !r.j?.user?.is_admin);
// offers
r = await call(`/api/listings/${L}/offers`, A.tok, 'POST', { amount: 5 }); rec('offer on own listing', r.s === 400, r.s);
for (const [nm, amount] of [['negative offer', -1], ['zero offer', 0], ['text offer', 'abc'], ['Infinity offer', '1e999'], ['offer above cap', 1e12]]) { r = await call(`/api/listings/${L}/offers`, C.tok, 'POST', { amount }); rec(nm, r.s === 400, r.s); }
r = await call(`/api/listings/${L}/offers`, Bu.tok, 'POST', { amount: 800 }); const oid = r.j.id; rec('valid offer', r.s === 201);
r = await call(`/api/listings/${L}/offers`, Bu.tok, 'POST', { amount: 700 }); rec('second pending offer refused', r.s === 409, r.s);
r = await call(`/api/offers/${oid}/respond`, C.tok, 'POST', { action: 'accept' }); rec('stranger accepts offer', r.s === 403, r.s);
r = await call(`/api/offers/${oid}/respond`, Bu.tok, 'POST', { action: 'accept' }); rec('buyer accepts own offer', r.s === 403, r.s);
r = await call(`/api/offers/${oid}/respond`, A.tok, 'POST', { action: 'counter', counter_amount: -50 }); rec('negative counter offer', r.s === 400, r.s);
await call(`/api/admin/listings/${L}/status`, null, 'POST', { status: 'hidden' });
// accept replay and double deal count
const dc = async u => (await call('/api/me', u.tok)).j.deals_completed;
const a0 = await dc(A); r = await call(`/api/offers/${oid}/respond`, A.tok, 'POST', { action: 'accept' }); r2 = await call(`/api/offers/${oid}/respond`, A.tok, 'POST', { action: 'accept' }); rec('accept replay refused', r2.s === 400, r2.s); rec('accepting an offer alone does not count a deal', (await dc(A)) === a0, `${a0} -> ${await dc(A)}`);
const cf1 = await call(`/api/offers/${oid}/confirm`, Bu.tok, 'POST', {}); const cf2 = await call(`/api/offers/${oid}/confirm`, Bu.tok, 'POST', {});
rec('buyer confirms receipt once', cf1.s === 200 && cf2.s === 409, `${cf1.s}/${cf2.s}`); rec('confirmed deal counts once', (await dc(A)) === a0 + 1, `${a0} -> ${await dc(A)}`);
// farming deals_completed via sold/repost cycle
const F = await mk(A); const f0 = await dc(A); for (let i = 0; i < 6; i++) { await call(`/api/listings/${F}/sold`, A.tok, 'POST'); await call(`/api/listings/${F}/repost`, A.tok, 'POST'); } rec('sold/repost cycle does not farm deals_completed', (await dc(A)) <= f0, `${f0} -> ${await dc(A)}`);
// ratings
r = await call('/api/ratings', C.tok, 'POST', { ratee_id: A.id, listing_id: L, stars: 1, comment: 'تقييم وهمي' }); rec('review-bomb by someone who never dealt with seller', r.s === 403, r.s);
r = await call('/api/ratings', C.tok, 'POST', { ratee_id: A.id, listing_id: 999999, stars: 1 }); rec('rating on nonexistent listing', r.s >= 400, r.s);
for (const stars of [0, 6, -1, 'x']) { r = await call('/api/ratings', Bu.tok, 'POST', { ratee_id: A.id, listing_id: L, stars }); rec('rating stars=' + stars, r.s === 400, r.s); }
r = await call('/api/ratings', Bu.tok, 'POST', { ratee_id: A.id, listing_id: L, stars: 5 }); rec('real counterpart can rate', r.s === 201, r.s);
r = await call('/api/ratings', Bu.tok, 'POST', { ratee_id: A.id, listing_id: L, stars: 5 }); rec('duplicate rating refused', r.s === 409, r.s);
r = await call('/api/ratings', A.tok, 'POST', { ratee_id: A.id, listing_id: L, stars: 5 }); rec('self rating refused', r.s === 400, r.s);
// moderation bypass
const H = await mk(A); await fetch(B + '/x'); 
// reports
r = await call('/api/reports', C.tok, 'POST', { listing_id: 999999, reason: 'x' }); rec('report on nonexistent listing', r.s === 404, r.s);
r = await call('/api/reports', C.tok, 'POST', { reported_user_id: C.id, reason: 'x' }); rec('report yourself', r.s === 400, r.s);
r = await call('/api/reports', C.tok, 'POST', { listing_id: L, reason: 'مخالف' }); r2 = await call('/api/reports', C.tok, 'POST', { listing_id: L, reason: 'مخالف' }); rec('duplicate open report refused', r.s === 201 && r2.s === 409, `${r.s}/${r2.s}`);
// rent
const RL = await mk(A, { listing_type: 'rent', rent_period: 'day', price: 100 }); 
if (RL) { r = await call(`/api/listings/${RL}/rent-requests`, Bu.tok, 'POST', { periods: 1e9, start_date: '2026-12-01' }); rec('rent request with absurd periods', r.s === 400, r.s); r = await call(`/api/listings/${RL}/rent-requests`, Bu.tok, 'POST', { periods: 2, start_date: '2026-12-01', proposed_rate: 1 }); rec('rent proposed rate far below price', r.s === 400, r.s); }
// chat
const conv = (await call(`/api/listings/${L}/chat`, C.tok, 'POST')).j.conversation_id;
r = await call(`/api/conversations/${conv}/messages`, Bu.tok); rec('read a stranger conversation', r.s === 404, r.s);
r = await call(`/api/conversations/${conv}/messages`, Bu.tok, 'POST', { body: 'تدخل' }); rec('post into a stranger conversation', r.s === 404, r.s);
r = await call(`/api/conversations/${conv}/messages`, C.tok, 'POST', { body: 'x'.repeat(100000) }); rec('100KB message does not fail (truncated)', r.s === 201 || r.s === 413 || r.s === 400, r.s);
r = await call('/chat-media/img-aaaa.png', C.tok); rec('chat-media for unknown file', r.s === 404, r.s);
r = await call('/chat-media/..%2f..%2fetc%2fpasswd', C.tok); rec('chat-media path traversal', r.s === 404, r.s);
r = await fetch(B + '/uploads/..%2f..%2fpackage.json'); rec('uploads path traversal', r.status !== 200, r.status);
// injection / odd input
r = await call("/api/listings?q=' OR 1=1 --&min_price=abc&max_price=1e999&sort=;drop table users"); rec('SQL-ish search params do not 500', r.s < 500, r.s);
r = await call('/api/listings/abc'); rec('non-numeric listing id does not 500', r.s < 500, r.s);
r = await call('/api/listings/1%00'); rec('null byte listing id does not 500', r.s < 500, r.s);
r = await fetch(B + '/api/listings', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + C.tok }, body: '{bad json' }); rec('malformed JSON does not 500', r.status === 400, r.status);
r = await call('/api/listings', C.tok, 'POST', { title: '<img src=x onerror=alert(1)>اختبار', price: 5, category_id: cat }); rec('HTML in title accepted but returned as JSON text only', r.s < 500, r.s);
// auth
r = await call('/api/me', 'x'.repeat(48)); rec('forged token', r.s === 401, r.s);
const bad = []; for (let i = 0; i < 8; i++) bad.push((await call('/api/auth/login', null, 'POST', { phone: A.phone, pin: '000' + i })).s); rec('PIN brute force locked after 5 tries', bad.slice(5).every(s => s === 429), bad.join(','));
r = await call('/api/auth/login', null, 'POST', { phone: { $ne: 1 }, pin: '1234' }); rec('NoSQL-style object as phone', r.s < 500 && r.s !== 200, r.s);
r = await call('/api/auth/register', null, 'POST', { name: 'ب', phone: '01000000000', pin: '12' , code: await codeFor('01000000000') }); rec('weak pin refused', r.s === 400, r.s);
// settings
const ADM = (await call('/api/auth/login', null, 'POST', { phone: process.env.ADMIN_PHONE || '01000000000', pin: process.env.ADMIN_PIN || '0000' }));
if (ADM.j?.token) { r = await call('/api/admin/settings', ADM.j.token, 'POST', { featured_price: -5 }); rec('admin negative featured price', r.s === 400, r.s); r = await call('/api/admin/settings', ADM.j.token, 'POST', { store_name: 'x'.repeat(5000) }); rec('admin huge store name', r.s === 400, r.s);
  r = await call(`/api/admin/listings/${H}/status`, ADM.j.token, 'POST', { status: 'rejected' }); r2 = await call(`/api/listings/${H}/repost`, A.tok, 'POST'); const st = (await call(`/api/admin/listings`, ADM.j.token)).j.listings.find(x => x.id === H)?.status; rec('owner re-activates a moderator-rejected listing via repost', r2.s === 403 && st === 'rejected', `${r2.s} status ${st}`);
  r = await call(`/api/listings/${H}/sold`, A.tok, 'POST'); rec('owner marks rejected listing sold', r.s === 403, r.s);
} else console.log('# admin login not available, admin probes skipped');
// load
const t0 = Date.now(); const rs = await Promise.all(Array.from({ length: 2000 }, (_, i) => call(['/api/listings', '/api/meta', `/api/listings/${L}`, '/api/search/trending'][i % 4])));
rec('2000 concurrent public reads: no 5xx', rs.every(x => x.s < 500), `${Date.now() - t0}ms, statuses ${[...new Set(rs.map(x => x.s))]}`);
const ws = await Promise.all(Array.from({ length: 200 }, (_, i) => call(`/api/conversations/${conv}/messages`, C.tok, 'POST', { body: 'ضغط ' + i })));
rec('200 concurrent chat writes: no 5xx, rate limit holds', ws.every(x => x.s < 500) && ws.filter(x => x.s === 201).length <= 31, `${ws.filter(x => x.s === 201).length} accepted`);
console.log(`\n${holes.length} holes of ${seen.length}`); process.exit(holes.length ? 1 : 0);
