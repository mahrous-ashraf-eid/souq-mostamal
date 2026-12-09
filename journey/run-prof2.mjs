import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4792, DBG = 9471;
const dataDir = '/tmp/jdata-prof2', profile = '/tmp/jprofile-prof2';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const setFile = async (path) => { const doc = await s.send('DOM.getDocument', { depth: -1 }); const q = await s.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' }); await s.send('DOM.setFileInputFiles', { files: [path], nodeId: q.nodeId }); return 'set'; };
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/my/profile', 2000);
  console.log('panel text:', (await s.evaluate(`document.querySelector('main .card:last-of-type')?.innerText.replace(/\\n+/g,' | ').slice(0,200)`)));
  await setFile('/tmp/avatar-ok.png'); await sleep(1800);
  const url = await s.evaluate(`(()=>{const i=[...document.querySelectorAll('main img')].find(x=>x.src.includes('/uploads/')); return i? i.getAttribute('src') : 'NO IMG YET'})()`);
  console.log('img after upload:', url);
  console.log('save:', await s.clickText(/احفظ التغييرات/)); await sleep(2200);
  console.log('me from API:', JSON.stringify((await j('/api/me', 'GET', null, buyer.token)).j).slice(0, 160));
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/my/profile', 1800);
  console.log('img after reload:', await s.evaluate(`(()=>{const i=[...document.querySelectorAll('main img')].find(x=>x.src.includes('/uploads/')); return i? i.getAttribute('src') : 'NO IMG'})()`));
  await s.shot('/downloads/pf-10-persist.png');
  // remove picture
  console.log('remove:', await s.clickText(/امسح الصورة/)); await sleep(2000);
  console.log('me after remove:', JSON.stringify((await j('/api/me', 'GET', null, buyer.token)).j).slice(0, 120));
  await s.shot('/downloads/pf-11-removed.png');
  // chat back button on a real conversation
  const conv = (await j('/api/listings/1/chat', 'POST', {}, buyer.token)).j;
  const cid = conv.conversation_id || conv.id;
  console.log('conv', cid);
  await s.nav(`#/chat/${cid}`, 2200);
  console.log('back btn:', await s.evaluate(`(()=>{const b=document.querySelector('.chat-back'); if(!b) return 'MISSING'; const r=b.getBoundingClientRect(); return 'visible='+(r.width>0)+' '+Math.round(r.width)+'x'+Math.round(r.height)})()`));
  await s.shot('/downloads/pf-12-chat-back.png');
  await s.evaluate(`document.querySelector('.chat-back').click()`); await sleep(1500);
  console.log('after back:', await s.evaluate('location.hash'));
  // desktop: the back button must be hidden
  await s.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await s.nav(`#/chat/${cid}`, 2000);
  console.log('desktop back btn:', await s.evaluate(`(()=>{const b=document.querySelector('.chat-back'); const r=b.getBoundingClientRect(); return 'visible='+(r.width>0)})()`));
  // security notice must survive the switches
  await j('/api/me/notification-prefs', 'PUT', { messages: false, offers: false, search_alerts: false, listing_updates: false }, buyer.token);
  await j('/api/me/pin', 'POST', { old_pin: '1234', new_pin: '998877' }, buyer.token);
  const t2 = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '998877' })).j.token;
  console.log('notifs all muted + pin change:', JSON.stringify(((await j('/api/my/notifications', 'GET', null, t2)).j.notifications || []).map(n => n.kind)));
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
