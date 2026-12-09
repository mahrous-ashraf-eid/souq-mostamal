import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4801, DBG = 9478;
const dataDir = '/tmp/jdata-adm', profile = '/tmp/jprofile-adm';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j;
const user = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const A = admin.token;
console.log('meta before:', JSON.stringify((await j('/api/meta')).j).slice(0, 140));
console.log('long store name ->', (await j('/api/admin/settings', 'POST', { store_name: 'ا'.repeat(81) }, A)).s);
console.log('long announcement ->', (await j('/api/admin/settings', 'POST', { announcement: 'ا'.repeat(301) }, A)).s);
console.log('negative price ->', (await j('/api/admin/settings', 'POST', { featured_price: -5 }, A)).s);
console.log('price over 100k ->', (await j('/api/admin/settings', 'POST', { featured_price: 100001 }, A)).s);
console.log('donate age 400 ->', (await j('/api/admin/settings', 'POST', { donate_min_age_days: 400 }, A)).s);
console.log('non-admin attempt ->', (await j('/api/admin/settings', 'POST', { store_name: 'x' }, user.token)).s);
console.log('valid save ->', (await j('/api/admin/settings', 'POST', { store_name: 'سوق المستعمل', announcement: 'اختبار إعلان الأدمن', featured_price: 25 }, A)).s);
const meta2 = (await j('/api/meta')).j;
console.log('meta after:', JSON.stringify({ store_name: meta2.store_name, announcement: meta2.announcement, featured_price: meta2.featured_price }));
// demo clear guard
console.log('demo clear wrong phrase ->', JSON.stringify(await j('/api/admin/demo/clear', 'POST', { confirm: 'امسح' }, A)));
// does the feature price reach the user action?
const mine = (await j('/api/listings', 'POST', { title: 'إعلان للتمييز', price: 1000, category_id: meta2.categories[0].id, condition: 'جيد', governorate: 'القاهرة' }, user.token)).j;
console.log('feature a listing ->', JSON.stringify(await j(`/api/listings/${mine.id}/feature`, 'POST', {}, user.token)));
const s = await session({ debugPort: DBG, width: 390, height: 844 });
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(user.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  console.log('header brand:', await s.evaluate(`document.querySelector('.brand')?.innerText.trim()`));
  console.log('announcement visible above the fold:', await s.evaluate(`(()=>{const el=[...document.querySelectorAll('body *')].find(e=>e.children.length===0&&e.textContent.trim()==='اختبار إعلان الأدمن'); if(!el) return 'not found'; const r=el.getBoundingClientRect(); return 'found at y='+Math.round(r.top)+' (viewport '+window.innerHeight+')'})()`));
  await s.shot('/downloads/adm-1-home.png');
  await s.evaluate('window.scrollTo(0, document.body.scrollHeight)'); await sleep(900);
  await s.shot('/downloads/adm-2-footer.png');
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(A)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/admin', 2000);
  await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.tabs button')].find(x=>/الإعدادات/.test(x.textContent)); if(b) b.click(); return b? 'tab' : 'no tab'})()`);
  await sleep(1500);
  console.log('settings tab:', await s.evaluate(`document.querySelector('main').innerText.replace(/\\n+/g,' | ').slice(0,240)`));
  await s.shot('/downloads/adm-3-settings.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
