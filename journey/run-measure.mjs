import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4794, DBG = 9473;
const dataDir = '/tmp/jdata-meas', profile = '/tmp/jprofile-meas';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const me = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/my/profile', 2200);
  console.log(await s.evaluate(`(()=>{
    const w=window.innerWidth;
    const wide=[...document.querySelectorAll('body *')].filter(e=>{const r=e.getBoundingClientRect(); return r.width>0 && (r.right>w+1 || r.left<-1)}).slice(0,8).map(e=>({tag:e.tagName,cls:(e.className||'').toString().slice(0,30),left:Math.round(e.getBoundingClientRect().left),right:Math.round(e.getBoundingClientRect().right),w:Math.round(e.getBoundingClientRect().width)}));
    return JSON.stringify({innerWidth:w, scrollWidth:document.documentElement.scrollWidth, bodyScroll:document.body.scrollWidth, scrollLeft:document.documentElement.scrollLeft, wide}, null, 1)})()`));
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
