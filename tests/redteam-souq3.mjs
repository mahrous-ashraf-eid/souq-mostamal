// Souq red-team probe, round 3: token storage, suspension, bulk moderation, fuzzing, spoofing, races.
// Start server on a throwaway DB: SOUQ_DB=/tmp/x.db PORT=3700 node server/seed.js --force; ... node server/index.js &
//   BASE=http://localhost:3700 node tests/redteam-souq3.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/redteam-souq3.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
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
const admin = (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token;

// --- sessions are stored hashed ---
import Database from 'better-sqlite3';
const dbf = new Database(process.env.SOUQ_DB || '/tmp/sq.db', { readonly: true });
const toks = dbf.prepare('SELECT token FROM sessions').all().map(r => r.token);
rec('no plaintext session token in DB', !toks.includes(A.tok) && !toks.includes(admin) && toks.every(t => t.length === 64));
rec('a stolen DB hash is not accepted as a bearer token', (await call('/api/me', toks[0])).s === 401);

// --- suspension ---
rec('admin cannot suspend an admin', (await call('/api/admin/users/1/suspend', admin, 'POST', { suspended: true })).s === 400);
rec('normal user cannot suspend', (await call(`/api/admin/users/${Bu.id}/suspend`, C.tok, 'POST', { suspended: true })).s === 403);
rec('suspend works', (await call(`/api/admin/users/${C.id}/suspend`, admin, 'POST', { suspended: true, reason: 'spam' })).s === 200);
rec('suspended user cannot post', (await call('/api/listings', C.tok, 'POST', { title: 'x', price: 1 })).s === 403);
rec('suspended user cannot chat', (await call(`/api/listings/${L}/chat`, C.tok, 'POST', {})).s === 403);
rec('suspended user can still read', (await call('/api/me', C.tok)).s === 200);
rec('suspended user cannot un-suspend self', (await call(`/api/admin/users/${C.id}/suspend`, C.tok, 'POST', { suspended: false })).s === 403);
await call(`/api/admin/users/${C.id}/suspend`, admin, 'POST', { suspended: false });
// --- bulk + audit ---
const L3 = await mk(A), L4 = await mk(A);
rec('non-admin bulk refused', (await call('/api/admin/listings/bulk-status', A.tok, 'POST', { ids: [L3], status: 'hidden' })).s === 403);
for (const [n, b] of [['string ids', { ids: ['1; DROP'], status: 'hidden' }], ['huge ids', { ids: Array(500).fill(1), status: 'hidden' }], ['bad status', { ids: [L3], status: 'sold; x' }], ['object ids', { ids: { a: 1 }, status: 'hidden' }]])
  rec('bulk rejects ' + n, (await call('/api/admin/listings/bulk-status', admin, 'POST', b)).s === 400);
const bk = await call('/api/admin/listings/bulk-status', admin, 'POST', { ids: [L3, L4], status: 'hidden' });
rec('bulk hides', bk.j?.changed === 2);
const au = await call('/api/admin/audit', admin); rec('audit log records actions', (au.j.log || []).some(x => x.action === 'listing_hidden') && (au.j.log || []).some(x => x.action === 'user_suspend'));
rec('audit log admin only', (await call('/api/admin/audit', A.tok)).s === 403);

// --- JSON type fuzz on public write endpoints ---
const weird = [null, 1, -1, 1e999, 'x'.repeat(100000), [], [[[[[[]]]]]], { a: { b: { c: {} } } }, true, '\u202e\u0000', '__proto__', { __proto__: { admin: 1 } }];
let crashed = false;
for (const w of weird) for (const [p, m] of [['/api/listings', 'POST'], [`/api/listings/${L}`, 'PUT'], [`/api/listings/${L}/offers`, 'POST'], [`/api/listings/${L}/report`, 'POST'], [`/api/listings/${L}/chat`, 'POST'], ['/api/auth/login', 'POST'], ['/api/auth/register', 'POST'], ['/api/auth/recover/start', 'POST']]) {
  const r = await call(p, A.tok, m, { title: w, price: w, amount: w, body: w, reason: w, phone: w, pin: w, name: w, category_id: w, images: w, status: w });
  if (r.s >= 500) { crashed = true; console.log('  500 on', m, p, JSON.stringify(w).slice(0, 30)); }
}
rec('JSON type fuzz never causes a 5xx', !crashed);
rec('server alive after fuzz', (await call('/api/meta')).s === 200);
const mal = await fetch(B + '/api/listings', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + A.tok }, body: '{"title":' }); rec('malformed JSON is 400, not 500', mal.status === 400);
const deep = await call('/api/listings', A.tok, 'POST', JSON.parse('['.repeat(2000) + ']'.repeat(2000))); rec('deeply nested JSON handled', deep.s < 500);
const qs = await call('/api/listings?q=' + 'a'.repeat(5000) + '&min=abc&max=-1&sort=;DROP&page=-9&limit=99999&category=x'); rec('search param fuzz is safe', qs.s < 500, qs.s);
const lim = await call('/api/listings?limit=99999'); rec('limit is capped', (lim.j?.listings || []).length <= 200, (lim.j?.listings || []).length);

// --- unicode / RTL spoofing in names and titles ---
const sp = await reg('\u202eevil\u202c\u200b\u200b'); const spMe = await call('/api/me', sp.tok);
rec('bidi/zero-width chars stripped from display name', !/[\u202a-\u202e\u2066-\u2069\u200b-\u200f]/.test(spMe.j?.user?.name ?? spMe.j?.name ?? ''), JSON.stringify(spMe.j?.user?.name ?? spMe.j?.name));
const sl = await call('/api/listings', A.tok, 'POST', { title: 'جهاز\u202e 0001 \u200bرخيص', price: 100, category_id: cat, condition: 'جيد', governorate: 'القاهرة', description: 'ok' });
const sd = sl.j?.id ? (await call(`/api/listings/${sl.j.id}`)).j : null;
rec('bidi chars stripped from listing title', !sd || !/[\u202a-\u202e\u2066-\u2069\u200b-\u200f]/.test(JSON.stringify(sd.listing?.title ?? sd.title ?? '')), sl.s);

// --- races: parallel offers / accept / sold ---
const L5 = await mk(A);
const offs = await Promise.all([1, 2, 3, 4, 5].map(i => call(`/api/listings/${L5}/offers`, Bu.tok, 'POST', { amount: 700 + i })));
const okOffers = offs.filter(o => o.s === 200 || o.s === 201).length; rec('parallel offers from one buyer do not pile up unbounded', okOffers <= 3, okOffers);
const sold = await Promise.all([call(`/api/listings/${L5}/sold`, A.tok, 'POST', {}), call(`/api/listings/${L5}/sold`, A.tok, 'POST', {})]);
rec('double mark-sold does not 500', sold.every(s => s.s < 500));
// --- report / rating abuse ---
const rp = await Promise.all([1, 2, 3, 4, 5, 6].map(() => call(`/api/listings/${L}/report`, Bu.tok, 'POST', { reason: 'spam' })));
rec('one account cannot spam-report the same listing', rp.filter(r => r.s === 200 || r.s === 201).length <= 1, rp.map(r => r.s).join(','));
rec('self-report refused', (await call(`/api/listings/${L}/report`, A.tok, 'POST', { reason: 'spam' })).s >= 400);
// --- enumeration ---
const e1 = await call('/api/auth/login', null, 'POST', { phone: '01099999999', pin: '123456' }); const e2 = await call('/api/auth/login', null, 'POST', { phone: A.phone || '01000000000', pin: '111111' });
rec('login error identical for unknown vs known phone', e1.s === e2.s && JSON.stringify(e1.j) === JSON.stringify(e2.j), e1.s + '/' + e2.s);

// --- round 11: chat spam ---
{
  const S = await reg('بائع2'), K = await reg('مشتري2'); const LS = await mk(S);
  const ch = await call(`/api/listings/${LS}/chat`, K.tok, 'POST', {}); const cid = ch.j?.conversation_id || ch.j?.id;
  const rs = []; for (let i = 0; i < 6; i++) rs.push((await call(`/api/conversations/${cid}/messages`, K.tok, 'POST', { body: 'نفس الرسالة' })).s);
  rec('identical message spam stops after 3', rs.filter(x => x === 201 || x === 200).length === 3, rs.join(','));
  const ok2 = await call(`/api/conversations/${cid}/messages`, K.tok, 'POST', { body: 'رسالة مختلفة' }); rec('a different message still goes through', ok2.s === 201 || ok2.s === 200, ok2.s);
  await call(`/api/admin/listings/${LS}/status`, admin, 'POST', { status: 'hidden' });
  const K2 = await reg('مشتري3'); rec('cannot open a new chat on a hidden listing', (await call(`/api/listings/${LS}/chat`, K2.tok, 'POST', {})).s === 404);
}

// --- round 13: upload type fuzz (images arrive as data URLs on listings) ---
{
  const U = await reg('رافع'); const send = async (img) => call('/api/listings', U.tok, 'POST', { title: 'رفع اختبار', price: 10, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: [img] });
  const stored = async (r) => r.j?.id ? ((await call(`/api/listings/${r.j.id}`)).j.images || []) : [];
  const b64 = (str) => Buffer.from(str).toString('base64');
  const cases = [
    ['svg with script', 'data:image/svg+xml;base64,' + b64('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['html as image', 'data:text/html;base64,' + b64('<script>alert(1)</script>')],
    ['php polyglot jpeg', 'data:image/jpeg;base64,' + b64('\xff\xd8\xff\xe0<?php system($_GET[1]); ?>')],
    ['js scheme', 'javascript:alert(1)'],
    ['remote url', 'https://evil.example/x.png'],
    ['path traversal name', '../../etc/passwd'],
    ['empty data url', 'data:image/png;base64,'],
  ];
  for (const [n, img] of cases) {
    const r = await send(img); const st = await stored(r);
    const bad = st.some(x => /\.(svg|html|php|js)(\?|$)/i.test(x) || /^(https?:|javascript:)/i.test(x) || x.includes('..'));
    rec('upload fuzz: ' + n, r.s < 500 && !bad, r.s + ' ' + JSON.stringify(st).slice(0, 60));
  }
  const many = await call('/api/listings', U.tok, 'POST', { title: 'كتير', price: 10, category_id: cat, condition: 'جيد', governorate: 'القاهرة', images: Array(40).fill('data:image/png;base64,') });
  rec('40 images in one listing handled', many.s < 500, many.s);
}
// --- session fixation / logout ---
await call('/api/auth/logout', A.tok, 'POST'); rec('logged-out token dead', (await call('/api/me', A.tok)).s === 401);
console.log(`\n${holes.length} holes of ${total}`); if (holes.length) console.log('HOLES:', holes.join(' | '));
process.exit(holes.length ? 1 : 0);
