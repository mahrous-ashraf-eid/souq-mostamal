import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4803, DBG = 9479;
const dataDir = '/tmp/jdata-deal', profile = '/tmp/jprofile-deal';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const toastTxt = () => s.evaluate(`(()=>{const e=document.getElementById('souq-toast'); return e&&e.textContent.trim()? e.textContent.trim() : 'none'})()`);
const body = () => s.evaluate(`document.querySelector('main').innerText.replace(/\\n+/g,' | ').slice(0,200)`);
const setNum = (sel, v) => s.evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(sel)}); if(!i) return 'NO INPUT'; const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(String(v))}); i.dispatchEvent(new Event('input',{bubbles:true})); return 'set '+i.value})()`);
try {
  // buyer: make an offer on the seller's washing machine (listing 7)
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/listing/7', 2000);
  console.log('1 buyer offer btn:', await s.clickText(/قدّم عرض/)); await sleep(800);
  console.log('2 amount:', await setNum('main input[type=number]', '7000'));
  console.log('3 send:', await s.clickText(/^(إرسال العرض|ابعت العرض|قدّم)/)); await sleep(2000);
  console.log('4 toast:', await toastTxt());
  await s.shot('/downloads/deal-1-offer.png');
  // seller: accept from the chat thread
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(seller.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/notifications', 2000);
  console.log('5 seller notifs:', await body());
  const conv = (await j('/api/conversations', 'GET', null, seller.token)).j.conversations[0];
  await s.nav(`#/chat/${conv.id}`, 2200);
  console.log('6 thread:', await body());
  await s.shot('/downloads/deal-2-thread.png');
  console.log('7 accept:', await s.clickText(/^قبول$/)); await sleep(2200);
  console.log('8 toast:', await toastTxt());
  console.log('9 thread after accept:', await body());
  await s.shot('/downloads/deal-3-accepted.png');
  // buyer: confirm receipt
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav(`#/chat/${conv.id}`, 2200);
  console.log('10 buyer thread:', await body());
  console.log('11 confirm:', await s.clickText(/أكد الاستلام|تأكيد الاستلام/)); await sleep(2200);
  console.log('12 toast:', await toastTxt());
  console.log('13 thread after confirm:', await body());
  await s.shot('/downloads/deal-4-confirmed.png');
  // rating
  await s.nav('#/listing/7', 2000);
  console.log('14 rate:', await s.clickText(/قيّم|تقييم/)); await sleep(1000);
  console.log('15 panel:', await body());
  await s.shot('/downloads/deal-5-rating.png');
  const me = (await j('/api/me', 'GET', null, seller.token)).j;
  console.log('16 seller deals_completed:', me.deals_completed, 'rating_count:', me.rating_count);
  const l = (await j('/api/listings/7')).j;
  console.log('17 listing status:', l.status);
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
