import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4783, DBG = 9462;
const dataDir = '/tmp/jdata-inv4', profile = '/tmp/jprofile-inv4';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const out = [];
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const probe = async (name) => {
  const r = await s.evaluate(`(()=>{const b=document.body.innerText; const back=[...document.querySelectorAll('button,a')].filter(e=>/رجوع|back|←|›/.test((e.getAttribute('aria-label')||'')+(e.textContent||''))).map(e=>(e.textContent||'').trim().slice(0,12)); return JSON.stringify({len:b.length, back, msgs:document.querySelectorAll('.msg').length, head:b.slice(0,70).replace(/\\n/g,' | ')})})()`);
  const o = JSON.parse(r); out.push({ name, ...o }); console.log(name.padEnd(20), 'len=' + o.len, 'msgs=' + o.msgs, 'back=' + JSON.stringify(o.back), '|', o.head);
};
try {
  const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
  const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/listing/7', 1800);
  await s.clickText(/كلّم البائع/); await sleep(2600);
  const cid = await s.evaluate(`location.hash`);
  console.log('thread hash', cid);
  console.log('typeInto:', await s.typeInto('.chat-input input:not([type=file])', 'لسه متاح؟ وفين مكان المعاينة؟'));
  console.log('field value:', await s.evaluate(`document.querySelector('.chat-input input:not([type=file])').value`));
  console.log('type:', await s.clickText(/^ابعت$/));
  await sleep(2200);
  await probe('after-send');
  await s.shot('/downloads/inv4-chat-sent.png');
  // seller replies through the API, then buyer thread reload shows it
  const convId = cid.split('/').pop();
  console.log('seller reply', JSON.stringify((await j(`/api/conversations/${convId}/messages`, 'POST', { body: 'متاح، المعاينة في الهرم' }, seller.token)).s));
  await s.nav('#/chat', 1500); await s.nav(`#/chat/${convId}`, 2500);
  await probe('thread-two-sides');
  await s.shot('/downloads/inv4-chat-two.png');
  await s.nav('#/chat', 2000);
  await probe('list-with-unread');
  await s.shot('/downloads/inv4-chat-list2.png');
  // message with empty body must not send
  await s.nav(`#/chat/${convId}`, 2000);
  const before = await s.evaluate(`document.querySelectorAll('.msg').length`);
  await s.clickText(/^ابعت$/); await sleep(800);
  const after = await s.evaluate(`document.querySelectorAll('.msg').length`);
  console.log('empty-send guard:', before, '->', after);
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
fs.writeFileSync('/tmp/inventory-4.json', JSON.stringify(out, null, 1));
process.exit(0);
