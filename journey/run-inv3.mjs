import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4781, DBG = 9461;
const dataDir = '/tmp/jdata-inv3', profile = '/tmp/jprofile-inv3';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const out = [];
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const rec = async (name) => { const st = JSON.parse(await s.state()); const empty = await s.evaluate(`(()=>{const e=document.querySelector('main .empty'); return e? e.innerText.trim().slice(0,60):null})()`); out.push({ name, ...st, empty }); console.log(name.padEnd(22), 'len=' + String(st.len).padStart(5), 'spin=' + st.spinners, 'empty=' + (empty ? JSON.stringify(empty) : 'no'), st.head.slice(0, 60)); };
try {
  const me = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
  const listings = (await j('/api/listings?limit=40')).j.listings;
  let cand = null;
  for (const l of listings) { const d = (await j('/api/listings/' + l.id)).j; if (d.seller && d.seller.id !== me.user.id) { cand = d; break; } }
  console.log('candidate', cand.id, cand.title, 'seller', cand.seller.id);
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await rec('home-loggedin');

  await s.nav(`#/listing/${cand.id}`, 2000);
  await rec('listing');
  console.log('click:', await s.clickText(/كلّم البائع/));
  await sleep(2600);
  await rec('chat-thread-new');
  await s.shot('/downloads/inv3-chat-thread.png');
  const typed = await s.typeInto('textarea', 'لسه متاح؟');
  console.log('type:', typed);
  const sendBtn = await s.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/إرسال|ابعت|send/i.test(x.textContent||'')); return b? (b.textContent||'').trim() : 'NONE'})()`);
  console.log('sendBtn:', sendBtn);
  console.log('click send:', await s.clickText(/إرسال|ابعت/));
  await sleep(2000);
  await rec('chat-thread-sent');
  await s.shot('/downloads/inv3-chat-sent.png');

  await s.nav('#/chat', 2000);
  await rec('chat-list');
  await s.shot('/downloads/inv3-chat-list.png');

  await s.nav(`#/seller/${cand.seller.id}`, 2000);
  await rec('seller-with-listings');
  await s.shot('/downloads/inv3-seller.png');

  await s.nav('#/notifications', 2000);
  await rec('notifications');
  await s.shot('/downloads/inv3-notifications.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
fs.writeFileSync('/tmp/inventory-3.json', JSON.stringify(out, null, 1));
process.exit(0);
