import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4807, DBG = 9482;
const dataDir = '/tmp/jdata-fs', profile = '/tmp/jprofile-fs';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j;
await j('/api/admin/settings', 'POST', { announcement: 'شريط إعلان تجريبي أعلى الصفحة', store_name: 'سوق المستعمل', donate_min_age_days: 2 }, admin.token);
const s = await session({ debugPort: DBG, width: 390, height: 844 });
try {
  for (const [w, h, tag] of [[390, 844, '390'], [768, 1024, '768'], [1280, 900, '1280']]) {
    await s.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: w === 390 ? 2 : 1, mobile: w < 800, screenWidth: w, screenHeight: h });
    await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2200);
    await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(admin.token)})`);
    await s.evaluate('location.reload()'); await sleep(2600);
    await s.nav('#/admin', 1800);
    await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.tabs button')].find(x=>/الإعدادات/.test(x.textContent)); if(b) b.click(); return 1})()`);
    await sleep(1500);
    await s.evaluate('window.scrollTo(0,0)'); await sleep(400);
    await s.shot(`/downloads/final-settings-${tag}.png`);
    console.log(tag, 'labels:', await s.evaluate(`(()=>{const l=[...document.querySelectorAll('main label')].map(x=>x.innerText).join(' / '); return l.slice(0,220)})()`));
  }
  await s.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await s.nav('#/', 1800);
  await s.shot('/downloads/final-announcement-390.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
