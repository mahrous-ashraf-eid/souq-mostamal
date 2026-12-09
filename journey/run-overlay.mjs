import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4796, DBG = 9475;
const dataDir = '/tmp/jdata-ovl', profile = '/tmp/jprofile-ovl';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const me = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const fakePrompt = () => s.evaluate(`(()=>{const e=new Event('beforeinstallprompt'); e.prompt=()=>{}; e.userChoice=Promise.resolve({outcome:'dismissed'}); window.dispatchEvent(e); return 'fired'})()`);
const audit = async (tag) => {
  const r = await s.evaluate(`(()=>{
    const bar=document.querySelector('.install-bar');
    const out={tag:${JSON.stringify(tag)}, hasBar: !!bar};
    if(bar){ const cs=getComputedStyle(bar); const b=bar.getBoundingClientRect(); out.position=cs.position; out.bar={top:Math.round(b.top),bottom:Math.round(b.bottom),h:Math.round(b.height)};
      out.overlaps=[...document.querySelectorAll('main button,main input,main select,main textarea,main a.btn')].filter(e=>{const r=e.getBoundingClientRect(); if(r.width<2||r.height<2) return false; return !(r.bottom<b.top||r.top>b.bottom||r.right<b.left||r.left>b.right);}).map(e=>(e.textContent||e.tagName).trim().slice(0,18));
    }
    const fab=document.querySelector('.assist-fab');
    out.fab = fab? getComputedStyle(fab).display : 'none';
    out.scrollW = document.documentElement.scrollWidth; out.innerW = window.innerWidth;
    return JSON.stringify(out)})()`);
  console.log(r);
};
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  console.log('prompt:', await fakePrompt()); await sleep(800);
  await audit('home');
  await s.nav('#/my/profile', 2000); await audit('profile');
  await s.shot('/downloads/ovl-1-profile.png');
  await s.nav('#/notifications', 1800); await audit('notifications');
  await s.shot('/downloads/ovl-2-notifs.png');
  const conv = (await j('/api/listings/1/chat', 'POST', {}, me.token)).j;
  await s.nav(`#/chat/${conv.conversation_id || conv.id}`, 2200); await audit('chat');
  await s.shot('/downloads/ovl-3-chat.png');
  // assistant launcher steps aside while scrolling down
  await s.nav('#/browse', 2000);
  console.log('fab before scroll:', await s.evaluate(`getComputedStyle(document.querySelector('.assist-fab')).display`));
  await s.evaluate('window.scrollTo(0, 500)'); await sleep(600);
  console.log('fab after scroll down:', await s.evaluate(`getComputedStyle(document.querySelector('.assist-fab')).display`));
  await s.evaluate('window.scrollTo(0, 0)'); await sleep(600);
  console.log('fab back at top:', await s.evaluate(`getComputedStyle(document.querySelector('.assist-fab')).display`));
  await s.shot('/downloads/ovl-4-browse.png');
  // desktop sanity
  await s.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await s.nav('#/my/profile', 2000); await audit('profile-desktop');
  await s.shot('/downloads/ovl-5-desktop.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
