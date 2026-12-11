// Inventory: visit every screen with a real account that has data, and record what is actually there.
import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 38210, CDP = 9320;
const server = await startServer({ port: PORT, dataDir: '/tmp/jdata-inv' });
const chrome = await startChrome(CDP, '/tmp/jprofile-inv');
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const ph = '01277007700';
const code = (await j('/api/auth/otp/start', 'POST', { phone: ph })).j.demo_code;
const me = (await j('/api/auth/register', 'POST', { name: 'مستخدم الجرد', phone: ph, pin: '482916', code })).j;
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;
const meta = (await j('/api/meta')).j;
const cat = meta.categories[0].id;
const mine = (await j('/api/listings', 'POST', { title: 'لابتوب للجرد', price: 9000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, me.token)).j;
const list = (await j('/api/listings?limit=3')).j.listings;
await j(`/api/listings/${list[1].id}/favorite`, 'POST', null, me.token);
const conv = (await j(`/api/listings/${list[1].id}/chat`, 'POST', {}, me.token)).j;
if (conv?.id) await j(`/api/conversations/${conv.id}/messages`, 'POST', { body: 'استفسار للجرد' }, me.token);

const routes = [
  ['home', '#/'], ['browse', '#/browse'], ['browse-rent', '#/browse?type=rent'], ['browse-donate', '#/browse?type=donate'],
  ['listing', `#/listing/${list[1].id}`], ['post-new', '#/post'], ['post-edit', `#/post/${mine.id}`],
  ['my-listings', '#/my/listings'], ['my-offers', '#/my/offers'], ['my-favorites', '#/my/favorites'],
  ['my-searches', '#/my/searches'], ['my-wanted', '#/my/wanted'], ['my-rentals', '#/my/rentals'],
  ['my-stats', '#/my/stats'], ['my-account', '#/my/account'],
  ['chat-list', '#/chat'], ['chat-thread', conv?.id ? `#/chat/${conv.id}` : '#/chat'],
  ['safety', '#/safety'], ['seller', `#/seller/${list[1].seller?.id || 1}`], ['prices', '#/prices'],
  ['compare', `#/compare?ids=${list[0].id},${list[1].id}`], ['notifications', '#/notifications'],
  ['wanted', '#/wanted'], ['login', '#/login'], ['notfound', '#/zzz'],
  ['admin-stats', '#/admin'], ['admin-analytics', '#/admin'], ['admin-reports', '#/admin'],
  ['admin-moderation', '#/admin'], ['admin-listings', '#/admin'], ['admin-users', '#/admin'],
  ['admin-types', '#/admin'], ['admin-settings', '#/admin'],
];
const rows = [];
const ONLY = process.env.VIEW || 'm';
for (const [tag, w, h, mobile, who] of [['m', 390, 900, true, 'user'], ['d', 1280, 900, false, 'user'], ['a', 390, 900, true, 'admin']].filter(([t]) => t === ONLY)) {
  const s = await session({ debugPort: CDP, width: w, height: h, scale: mobile ? 2 : 1, mobile });
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(who === 'admin' ? admin : me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  for (const [name, hash] of routes) {
    if (who === 'user' && name.startsWith('admin')) continue;
    if (who === 'admin' && !name.startsWith('admin')) continue;
    const before = { c: s.events.console.length, f: s.events.failed.length };
    await s.nav(hash, 1200);
    if (name.startsWith('admin-')) {
      const label = { 'admin-stats': 'نظرة عامة', 'admin-analytics': 'تحليلات', 'admin-reports': 'البلاغات', 'admin-moderation': 'المراقبة', 'admin-listings': 'الإعلانات', 'admin-users': 'المستخدمين', 'admin-types': 'تغيير نوع السعر', 'admin-settings': 'الإعدادات' }[name];
      await s.clickText(new RegExp(label)); await sleep(1100);
    }
    const st = JSON.parse(await s.state());
    const empty = await s.evaluate(`(()=>{const e=document.querySelector('main .empty'); return e? e.innerText.trim().slice(0,40):null})()`);
    const row = { who, tag, name, ...st, empty, console: s.events.console.slice(before.c), failed: s.events.failed.slice(before.f) };
    rows.push(row);
    if (st.len < 120 || row.console.length || row.failed.length || st.spinners > 0) await s.shot(`/downloads/inv-${tag}-${name}.png`);
    console.log(`${tag} ${name.padEnd(16)} len=${String(st.len).padStart(5)} spin=${st.spinners} empty=${empty ? 'YES' : 'no '} err=${row.console.length}/${row.failed.length} ${row.failed.slice(0,2).join(',')}`);
  }
  await s.close();
}
fs.writeFileSync(`/tmp/inventory-${ONLY}.json`, JSON.stringify(rows, null, 1));
chrome.kill('SIGKILL'); server.kill('SIGTERM');
console.log('ROWS', rows.length);
process.exit(0);
