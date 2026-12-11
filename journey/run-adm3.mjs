import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4804, DBG = 9480;
const dataDir = '/tmp/jdata-adm3', profile = '/tmp/jprofile-adm3';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j;
const A = admin.token;
const meta = (await j('/api/meta')).j;
// a brand-new account = 0 days old
const ph = '0155' + String(Date.now()).slice(-7);
const code = (await j('/api/auth/otp/start', 'POST', { phone: ph })).j.demo_code;
const fresh = (await j('/api/auth/register', 'POST', { name: 'حساب جديد', phone: ph, pin: '482916', code })).j;
const donate = { title: 'كتب مدرسية للتبرع', price: 50, category_id: meta.categories[0].id, condition: 'جيد', governorate: 'القاهرة', listing_type: 'donate' };
console.log('1 donate with min age 3 (default):', (await j('/api/listings', 'POST', donate, fresh.token)).s);
console.log('2 set min age 0:', (await j('/api/admin/settings', 'POST', { donate_min_age_days: 0 }, A)).s);
console.log('3 donate with min age 0:', (await j('/api/listings', 'POST', donate, fresh.token)).s);
console.log('4 set min age 1:', (await j('/api/admin/settings', 'POST', { donate_min_age_days: 1 }, A)).s);
console.log('5 donate with min age 1 (account is hours old):', JSON.stringify(await j('/api/listings', 'POST', { ...donate, title: 'تبرع تاني' }, fresh.token)));
console.log('6 meta reports the new value:', (await j('/api/meta')).j.donate_min_age_days);
const csv = await fetch(`${B}/api/admin/export/reports.csv`, { headers: { Authorization: 'Bearer ' + A } });
console.log('7 empty reports csv:', csv.status, JSON.stringify((await csv.text()).slice(0, 40)));
console.log('8 announcement set:', (await j('/api/admin/settings', 'POST', { announcement: 'إعلان تجريبي أعلى الصفحة', store_name: 'سوق المستعمل' }, A)).s);

const s = await session({ debugPort: DBG, width: 390, height: 844 });
const fabAudit = async (tag) => {
  const r = await s.evaluate(`(()=>{
    const fab=document.querySelector('.assist-fab');
    const vis = fab && getComputedStyle(fab).display!=='none';
    if(!vis) return JSON.stringify({tag:${JSON.stringify(tag)}, fab:'hidden'});
    const f=fab.getBoundingClientRect();
    const hits=[...document.querySelectorAll('main input,main select,main textarea,main button,main a.btn')].filter(e=>{const r=e.getBoundingClientRect(); if(r.width<2||r.height<2) return false; return !(r.bottom<f.top||r.top>f.bottom||r.right<f.left||r.left>f.right);}).map(e=>(e.textContent||e.tagName).trim().slice(0,16));
    return JSON.stringify({tag:${JSON.stringify(tag)}, fab:{top:Math.round(f.top),left:Math.round(f.left),w:Math.round(f.width)}, hits});
  })()`);
  console.log(r);
};
try {
  for (const [w, h, label] of [[390, 844, '390'], [768, 1024, '768'], [1280, 900, '1280']]) {
    await s.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 800, screenWidth: w, screenHeight: h });
    await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2200);
    await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(A)})`);
    await s.evaluate('location.reload()'); await sleep(2600);
    console.log(`--- ${label} ---`);
    console.log('announcement y:', await s.evaluate(`(()=>{const el=document.querySelector('.announcement-bar'); if(!el) return 'MISSING'; const r=el.getBoundingClientRect(); return 'top='+Math.round(r.top)+' h='+Math.round(r.height)+' text='+el.innerText.slice(0,20)})()`));
    await fabAudit(`${label} home`);
    await s.nav('#/admin', 1800);
    await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.tabs button')].find(x=>/الإعدادات/.test(x.textContent)); if(b) b.click(); return 1})()`);
    await sleep(1400);
    await fabAudit(`${label} admin-settings`);
    if (label === '390') await s.shot('/downloads/adm3-settings-390.png');
    if (label === '768') await s.shot('/downloads/adm3-settings-768.png');
    if (label === '1280') await s.shot('/downloads/adm3-settings-1280.png');
    await s.nav('#/my/profile', 1600);
    await fabAudit(`${label} profile-form`);
    await s.nav('#/post', 1600);
    await fabAudit(`${label} post-form`);
  }
  await s.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await s.nav('#/', 1800);
  await s.shot('/downloads/adm3-announcement.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
