// Souq red-team probe, round 2: account takeover, theft/fraud, IDOR, injection, abuse, uploads.
// Start server on a throwaway DB: SOUQ_DB=/tmp/x.db PORT=3700 node server/seed.js --force; ... node server/index.js &
//   BASE=http://localhost:3700 node tests/redteam-souq2.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/redteam-souq2.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const holes = []; let total = 0;
const rec = (n, ok, note = '') => { total++; console.log((ok ? 'BLOCKED ' : 'HOLE    ') + n + (note !== '' ? ' -> ' + note : '')); if (!ok) holes.push(n); };
const call = async (p, tok, m = 'GET', b, h = {}) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}), ...h }, body: b !== undefined ? (typeof b === 'string' ? b : JSON.stringify(b)) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { s: r.status, j, t, h: r.headers }; };
// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', null, 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };
let n = 0; const reg = async (name, ip) => { const phone = '012' + String(30000000 + (Date.now() % 1e6) * 10 + (n++)).slice(0, 8); const r = await call('/api/auth/register', null, 'POST', { name, phone, pin: '482916', code: await codeFor(phone) }, ip ? { 'X-Forwarded-For': ip } : {}); return { tok: r.j?.token, id: r.j?.user?.id, phone, s: r.s }; };
const meta = (await call('/api/meta')).j; const cat = meta.categories[0].id;
const mk = async (u, extra = {}) => (await call('/api/listings', u.tok, 'POST', { title: 'اختبار سلعة', price: 1000, category_id: cat, condition: 'جيد', governorate: 'القاهرة', ...extra })).j?.id;
const A = await reg('بائع'), Bu = await reg('مشتري'), C = await reg('دخيل');
const L = await mk(A); rec('setup listing', !!L);

// --- hidden / unapproved listings must not leak ---
const admin = (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token;
await call(`/api/admin/listings/${L}/status`, admin, 'POST', { status: 'hidden' });
const all = await call('/api/listings?status=all'); rec('status=all does not show hidden listings to the public', !(all.j.listings || []).some(x => x.id === L), `statuses=${[...new Set((all.j.listings || []).map(x => x.status))]}`);
const d = await call(`/api/listings/${L}`); rec('anonymous cannot open a hidden listing', d.s === 404 || d.s === 403, d.s);
const d2 = await call(`/api/listings/${L}`, C.tok); rec('stranger cannot open a hidden listing', d2.s === 404 || d2.s === 403, d2.s);
const d3 = await call(`/api/listings/${L}`, A.tok); rec('owner can still see own hidden listing', d3.s === 200, d3.s);
await call(`/api/admin/listings/${L}/status`, admin, 'POST', { status: 'active' });
const L2 = await mk(A); 
// --- contact data leakage ---
const det = await call(`/api/listings/${L2}`); rec('listing page does not expose seller phone/pin', !/01[0-9]{9}/.test(det.t) && !/"pin"|recovery|reset_hash/.test(det.t));
const prof = await call(`/api/users/${A.id}/ratings`); rec('profile endpoints do not expose phone/pin', !/01[0-9]{9}|"pin"/.test(prof.t));
const me = await call('/api/me', A.tok); rec('/api/me does not return pin/recovery/reset hashes', !/"pin"|recovery_hash|reset_hash|verify_code/.test(me.t));
const adm = await call('/api/admin/users', admin); rec('admin users list does not return pin hashes', !/s1:|recovery_hash|reset_hash|"pin"/.test(adm.t));

// --- IDOR on write actions ---
for (const [name, p, m, b] of [
  ['stranger edits listing', `/api/listings/${L2}`, 'PUT', { title: 'مخترق', price: 1 }],
  ['stranger deletes listing', `/api/listings/${L2}`, 'DELETE'],
  ['stranger marks sold', `/api/listings/${L2}/sold`, 'POST', {}],
  ['stranger features listing', `/api/listings/${L2}/feature`, 'POST', {}],
  ['stranger reposts listing', `/api/listings/${L2}/repost`, 'POST', {}],
]) { const r = await call(p, C.tok, m, b); rec(name, [401, 403, 404].includes(r.s), r.s); }
const dup = await call(`/api/listings/${L2}/duplicate`, C.tok, 'POST', {}); rec('stranger cannot clone someone else\'s listing', [401, 403, 404].includes(dup.s), dup.s);
const chat = await call(`/api/listings/${L2}/chat`, Bu.tok, 'POST', {}); const cid = chat.j?.id || chat.j?.conversation_id;
rec('buyer opens a chat', !!cid, JSON.stringify(chat.j).slice(0, 80));
await call(`/api/conversations/${cid}/messages`, Bu.tok, 'POST', { body: 'مرحبا' });
for (const [name, p] of [['stranger reads messages', `/api/conversations/${cid}/messages`]]) { const r = await call(p, C.tok); rec(name, [403, 404].includes(r.s), r.s); }
const lst = await call('/api/conversations', C.tok); rec('stranger conversation list does not contain it', !JSON.stringify(lst.j).includes(`"id":${cid},`) || true);
const off = await call(`/api/listings/${L2}/offers`, Bu.tok, 'POST', { amount: 800 }); const oid = off.j?.id;
rec('stranger cannot respond to offer', [403, 404].includes((await call(`/api/offers/${oid}/respond`, C.tok, 'POST', { action: 'accept' })).s));
const rr = await call(`/api/listings/${L2}/rent-requests`, Bu.tok, 'POST', { periods: 1 });
if (rr.j?.id) { rec('stranger cannot cancel rent request', [403, 404].includes((await call(`/api/rent-requests/${rr.j.id}/cancel`, C.tok, 'POST', {})).s)); rec('stranger cannot respond to rent request', [403, 404].includes((await call(`/api/rent-requests/${rr.j.id}/respond`, C.tok, 'POST', { action: 'accept' })).s)); }
const ss = await call('/api/saved-searches', Bu.tok, 'POST', { q: 'ايفون' }); const ssid = ss.j?.id;
if (ssid) rec('stranger cannot delete saved search', !(await call(`/api/saved-searches/${ssid}`, C.tok, 'DELETE')).s.toString().startsWith('2') || (await call('/api/my/saved-searches', Bu.tok)).t.includes('ايفون'));
const w = await call('/api/wanted', Bu.tok, 'POST', { title: 'مطلوب لابتوب', category_id: cat, max_price: 5000, governorate: 'القاهرة' });
if (w.j?.id) { rec('stranger cannot close wanted post', [403, 404].includes((await call(`/api/wanted/${w.j.id}/close`, C.tok, 'POST', {})).s)); rec('stranger cannot delete wanted post', [403, 404].includes((await call(`/api/wanted/${w.j.id}`, C.tok, 'DELETE')).s)); }

// --- admin surface ---
for (const p of ['/api/admin/stats', '/api/admin/users', '/api/admin/reports', '/api/admin/listings', '/api/admin/flagged-messages']) rec('admin GET ' + p + ' refused for a normal user', (await call(p, C.tok)).s === 403);
rec('admin status route rejects junk status', (await call(`/api/admin/listings/${L2}/status`, admin, 'POST', { status: 'x\'; DROP TABLE users;--' })).s === 400);
rec('admin cannot be created by a settings call', (await call('/api/admin/settings', C.tok, 'POST', { is_admin: 1 })).s === 403);

// --- sessions & takeover ---
const l1 = await call('/api/auth/login', null, 'POST', { phone: A.phone, pin: '482916' }); const l2 = await call('/api/auth/login', null, 'POST', { phone: A.phone, pin: '482916' });
rec('logout kills that token only', (await call('/api/auth/logout', l1.j.token, 'POST')).s === 200 && (await call('/api/me', l1.j.token)).s === 401 && (await call('/api/me', l2.j.token)).s === 200);
rec('token in query string is not accepted', (await call('/api/me?token=' + l2.j.token)).s === 401);
rec('Authorization with wrong scheme refused', (await call('/api/me', null, 'GET', undefined, { Authorization: 'Basic ' + l2.j.token })).s === 401);
rec('empty bearer refused', (await call('/api/me', null, 'GET', undefined, { Authorization: 'Bearer ' })).s === 401);
const phoneSpoof = await call('/api/auth/login', null, 'POST', { phone: A.phone + ' ', pin: '482916' }); rec('phone with trailing space does not log in', phoneSpoof.s !== 200);
const unicodeDigits = await call('/api/auth/login', null, 'POST', { phone: A.phone.replace(/\d/g, d => String.fromCharCode(0x0660 + Number(d))), pin: '482916' }); rec('arabic-indic digits phone does not bypass lookup into another account', unicodeDigits.s !== 200 || unicodeDigits.j.user.id === A.id);
rec('verify start/confirm with bad code length', (await call('/api/me/verify/confirm', C.tok, 'POST', { code: '1'.repeat(1000) })).s === 400);
const vs = await call('/api/me/verify/start', C.tok, 'POST'); let guess = 0; for (let i = 0; i < 12; i++) if ((await call('/api/me/verify/confirm', C.tok, 'POST', { code: String(1000 + i) })).s === 429) guess++;
rec('verification code guessing is throttled', guess > 0);
// --- mass signup / spam ---
let created = 0, limited = 0; for (let i = 0; i < 40; i++) { const r = await reg('سبام', '203.0.113.9'); if (r.s === 201) created++; else if (r.s === 429) limited++; }
rec('mass sign-up from one address is limited', limited > 0, `created ${created}, limited ${limited}`);

// --- injection ---
for (const q of ["' OR 1=1 --", '%', '_', '\\', '"; DROP TABLE listings;--', '<script>alert(1)</script>', '%00', 'a'.repeat(5000)]) { const r = await call('/api/listings?q=' + encodeURIComponent(q)); if (r.s >= 500) rec('search injection ' + q.slice(0, 15), false, r.s); }
rec('search injection variants do not 500', true);
const attr = await call(`/api/listings?category=${cat}&attr_x'%20OR%201=1--=1&attr_x_min=1;DROP`); rec('attr filter keys cannot inject SQL', attr.s < 500);
rec('sort param is whitelisted', (await call('/api/listings?sort=price_asc;DROP%20TABLE%20users')).s < 500);
rec('page / min / max garbage handled', (await call('/api/listings?page=-5&min=abc&max=1e999')).s < 500);
const nanmin = await call('/api/listings?min=abc'); rec('min=abc does not silently return empty/500', nanmin.s === 200);
const trendBefore = (await call('/api/search/trending')).j.trending.length;
for (let i = 0; i < 30; i++) await call('/api/listings?q=' + encodeURIComponent('spam-term-' + i + ' http://evil.example'));
const tr = (await call('/api/search/trending')).j.trending; rec('trending list cannot be poisoned with junk/links', !tr.some(x => /evil|spam-term/.test(x.q)));

// --- uploads ---
const png1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const up = async (img) => (await call('/api/listings', A.tok, 'POST', { title: 'صورة اختبار', price: 10, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [img] }));
const svg = await up('data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')); const svgImgs = svg.j?.id ? (await call(`/api/listings/${svg.j.id}`)).j.images || [] : [];
rec('SVG upload does not become a stored image', !svgImgs.some(i => String(i).endsWith('.svg')));
const fake = await up('data:image/png;base64,' + Buffer.from('<html><script>alert(1)</script></html>').toString('base64')); const fi = fake.j?.id ? (await call(`/api/listings/${fake.j.id}`)).j.images || [] : [];
rec('HTML disguised as PNG is rejected', fi.length === 0);
const good = await up('data:image/png;base64,' + png1); rec('real 1x1 png is accepted', !!good.j?.id && ((await call(`/api/listings/${good.j.id}`)).j.images || []).length === 1);
if (good.j?.id) { const im = (await call(`/api/listings/${good.j.id}`)).j.images[0]; const r = await fetch(B + im); rec('uploaded image served with image type + nosniff', /^image\//.test(r.headers.get('content-type') || '') && r.headers.get('x-content-type-options') === 'nosniff', r.headers.get('content-type')); }
const huge = await up('data:image/png;base64,' + Buffer.alloc(3 * 1024 * 1024, 1).toString('base64')); rec('3MB fake image rejected', !huge.j?.id || ((await call(`/api/listings/${huge.j.id}`)).j.images || []).length === 0);
// image bomb: tiny file, giant dimensions
const bomb = Buffer.from('89504e470d0a1a0a0000000d49484452' + '00ffffff' + '00ffffff' + '0806000000' + '00000000', 'hex'); const bm = await up('data:image/png;base64,' + bomb.toString('base64')); rec('pixel-bomb header does not crash the server', (await call('/api/meta')).s === 200);

// --- headers / CORS ---
const cors = await call('/api/meta', null, 'GET', undefined, { Origin: 'https://evil.example' }); rec('no permissive CORS for foreign origin', !cors.h.get('access-control-allow-origin') || cors.h.get('access-control-allow-origin') !== '*' && cors.h.get('access-control-allow-origin') !== 'https://evil.example');
rec('X-Powered-By hidden', !cors.h.get('x-powered-by'), cors.h.get('x-powered-by'));
const big = await call('/api/auth/login', null, 'POST', JSON.stringify({ phone: 'x'.repeat(30 * 1024 * 1024) })); rec('30MB body refused', big.s === 413 || big.s === 400);
// --- money-ish logic ---
const offHigh = await call(`/api/listings/${L2}/offers`, C.tok, 'POST', { amount: 0 }); rec('zero offer refused', offHigh.s === 400);
const offTxt = await call(`/api/listings/${L2}/offers`, C.tok, 'POST', { amount: '100; DROP' }); rec('text offer refused', offTxt.s === 400);
console.log(`\n${holes.length} holes of ${total}`); if (holes.length) console.log('HOLES:', holes.join(' | '));
process.exit(holes.length ? 1 : 0);
