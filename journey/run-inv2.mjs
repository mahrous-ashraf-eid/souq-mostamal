import { startServer, startChrome, session, sleep } from './harness.mjs';
const PORT = 38211, CDP = 9321;
const server = await startServer({ port: PORT, dataDir: '/tmp/jdata-inv2' });
const chrome = await startChrome(CDP, '/tmp/jprofile-inv2');
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const ph = '01277007711';
const code = (await j('/api/auth/otp/start', 'POST', { phone: ph })).j.demo_code;
const me = (await j('/api/auth/register', 'POST', { name: 'مستخدم الجرد ٢', phone: ph, pin: '482916', code })).j;
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j.token;
const meta = (await j('/api/meta')).j;
const cat = meta.categories[0].id;
const mine = (await j('/api/listings', 'POST', { title: 'لابتوب للجرد ٢', price: 9000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, me.token)).j;
const list = (await j('/api/listings?limit=3')).j.listings;
const s = await session({ debugPort: CDP, width: 390, height: 900, scale: 2 });
await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
await s.evaluate('location.reload()'); await sleep(3000);
for (const [name, hash] of [['seller', `#/seller/${list[1].seller?.id || 1}`], ['compare', `#/compare?ids=${list[0].id},${list[1].id}`], ['post-edit', `#/post/${mine.id}`], ['my-stats', '#/my/stats'], ['prices', '#/prices'], ['wanted', '#/wanted'], ['my-account', '#/my/account']]) {
  await s.nav(hash, 1800);
  console.log(name, await s.state());
  await s.shot(`/downloads/inv2-${name}.png`);
}
// admin settings tab, clicked inside the tab strip only
await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(admin)})`);
await s.evaluate('location.reload()'); await sleep(2500);
await s.nav('#/admin', 1800);
const r = await s.evaluate(`(()=>{const tabs=[...document.querySelectorAll('.tabs button')]; const b=tabs.find(x=>x.textContent.trim()==='الإعدادات'); if(!b) return 'no settings tab: '+tabs.map(x=>x.textContent.trim()).join('|'); b.click(); return 'clicked settings'})()`);
await sleep(1600);
console.log('admin settings:', r, await s.state());
await s.shot('/downloads/inv2-admin-settings.png');
await s.close(); chrome.kill('SIGKILL'); server.kill('SIGTERM'); process.exit(0);
