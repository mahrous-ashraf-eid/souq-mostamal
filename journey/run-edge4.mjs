import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4790, DBG = 9469;
const dataDir = '/tmp/jdata-edge4', profile = '/tmp/jprofile-edge4';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
const meta = (await j('/api/meta')).j;
const mineS = (await j('/api/listings', 'POST', { title: 'إعلان بيتحذف وانا فاتحه', price: 1000, category_id: meta.categories[0].id, condition: 'جيد', governorate: 'القاهرة' }, seller.token)).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const toastTxt = () => s.evaluate(`(()=>{const e=document.getElementById('souq-toast'); return e&&e.textContent.trim()? (e.className+'|'+e.textContent.trim()) : 'none'})()`);
const tap = async (re) => s.evaluate(`(()=>{const b=[...document.querySelectorAll('main button,main a.btn')].find(x=>new RegExp(${JSON.stringify(re)}).test(x.textContent||'')); if(!b) return 'NO BUTTON'; b.click(); return 'tapped '+(b.textContent||'').trim().slice(0,18)})()`);
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  // 1) buyer has the page open, seller deletes it, buyer taps "كلّم البائع"
  await s.nav(`#/listing/${mineS.id}`, 2000);
  console.log('open as buyer:', (await s.evaluate('document.body.innerText')).slice(0, 60).replace(/\n/g, ' | '));
  console.log('delete:', (await j(`/api/listings/${mineS.id}`, 'DELETE', null, seller.token)).s);
  console.log('tap chat:', await tap('كلّم البائع')); await sleep(2000);
  console.log('after tap chat:', JSON.stringify({ toast: await toastTxt(), url: await s.evaluate('location.hash') }));
  await s.shot('/downloads/edge4-buyer-deleted.png');
  // 2) refresh on the deleted page
  await s.evaluate('location.reload()'); await sleep(2500);
  console.log('after reload:', JSON.stringify({ text: (await s.evaluate('document.body.innerText')).slice(0, 70).replace(/\n/g, ' | ') }));
  await s.shot('/downloads/edge4-reload.png');
  // 3) owner side: own listing open, deleted elsewhere, then tap "عدّل"
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(seller.token)})`);
  await s.evaluate('location.reload()'); await sleep(2800);
  const mine2 = (await j('/api/listings', 'POST', { title: 'إعلان بيتحذف ٢', price: 900, category_id: meta.categories[0].id, condition: 'جيد', governorate: 'القاهرة' }, seller.token)).j;
  await s.nav(`#/listing/${mine2.id}`, 2000);
  console.log('owner open:', (await s.evaluate('document.body.innerText')).slice(0, 50).replace(/\n/g, ' | '));
  console.log('delete2:', (await j(`/api/listings/${mine2.id}`, 'DELETE', null, seller.token)).s);
  console.log('tap edit:', await tap('عدّل')); await sleep(2200);
  console.log('after tap edit:', JSON.stringify({ toast: await toastTxt(), url: await s.evaluate('location.hash'), text: (await s.evaluate('document.body.innerText')).slice(0, 80).replace(/\n/g, ' | ') }));
  await s.shot('/downloads/edge4-owner-edit.png');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
