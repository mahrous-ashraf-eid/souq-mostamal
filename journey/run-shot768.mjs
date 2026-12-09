import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4806, DBG = 9481;
const dataDir = '/tmp/jdata-s768', profile = '/tmp/jprofile-s768';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const admin = (await j('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).j;
await j('/api/admin/settings', 'POST', { announcement: 'شريط إعلان تجريبي', store_name: 'سوق المستعمل' }, admin.token);
const s = await session({ debugPort: DBG, width: 768, height: 1024 });
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(admin.token)})`);
  await s.evaluate('location.reload()'); await sleep(2800);
  await s.evaluate('window.scrollTo(0,0)'); await sleep(500);
  console.log('fab:', await s.evaluate(`(()=>{const f=document.querySelector('.assist-fab'); if(!f) return 'none'; const r=f.getBoundingClientRect(); const cs=getComputedStyle(f); return JSON.stringify({display:cs.display,pos:cs.position,top:Math.round(r.top),bottom:Math.round(r.bottom),left:Math.round(r.left),bottomCss:cs.bottom})})()`));
  await s.shot('/downloads/s768-home.png');
  await s.nav('#/admin', 1800);
  await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.tabs button')].find(x=>/الإعدادات/.test(x.textContent)); if(b) b.click(); return 1})()`);
  await sleep(1500);
  console.log('donate label:', await s.evaluate(`(()=>{const l=[...document.querySelectorAll('main label')].map(x=>x.innerText).filter(t=>/عمر حساب/.test(t)); return l.join(' | ')})()`));
  await s.shot('/downloads/s768-settings.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
