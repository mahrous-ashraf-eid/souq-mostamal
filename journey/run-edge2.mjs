import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4788, DBG = 9467;
const dataDir = '/tmp/jdata-edge2', profile = '/tmp/jprofile-edge2';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const me = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const R = {};
const toastTxt = () => s.evaluate(`(()=>{const e=document.getElementById('souq-toast'); return e? (e.className+'|'+e.textContent.trim()) : 'none'})()`);
const fill = async (label, value) => s.evaluate(`(()=>{const lab=${JSON.stringify(label)};
  const el=[...document.querySelectorAll('main input,main textarea,main select')].find(e=>((e.closest('.field')?.querySelector('label')?.innerText)||'').includes(lab)&&e.type!=='file');
  if(!el) return 'NOT FOUND '+lab;
  const proto=el.tagName==='SELECT'?window.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(el, ${JSON.stringify(String(value))});
  el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); return 'ok'})()`);
const press = async (re, times = 1) => s.evaluate(`(()=>{const b=[...document.querySelectorAll('main button')].find(x=>new RegExp(${JSON.stringify(re)}).test(x.textContent||'')); if(!b) return 'NO BUTTON'; let n=0; for(let i=0;i<${times};i++) b.click(); return 'clicked x${times} disabled='+b.disabled})()`);
const offline = async (on) => s.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: on ? 0 : -1, uploadThroughput: on ? 0 : -1 });
const pubListing = async (title) => {
  await s.nav('#/post', 1500);
  await s.clickText(/موبايلات/); await sleep(300);
  await press('التالي'); await sleep(700);
  await fill('عنوان الإعلان', title); await fill('السعر', '5000'); await fill('الوصف', 'وصف للاختبار');
  await sleep(300); await press('التالي'); await sleep(700);
  await fill('المحافظة', 'القاهرة'); await sleep(400);
};
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);

  // A) triple-tap on publish
  await pubListing('تست دوسة مزدوجة');
  console.log('A press x3:', await press('انشر الإعلان', 3));
  await sleep(3500);
  const mine = (await j('/api/my/listings', 'GET', null, me.token)).j;
  R.A = { url: await s.evaluate('location.hash'), count: (mine.listings || []).length, titles: (mine.listings || []).map(l => l.title) };
  await s.shot('/downloads/edge2-A-double.png');
  console.log('A', JSON.stringify(R.A));

  // B) back after publish
  await s.evaluate('history.back()'); await sleep(2000);
  R.B = { url: await s.evaluate('location.hash'), text: (await s.evaluate('document.body.innerText')).slice(0, 90).replace(/\n/g, ' | ') };
  await s.shot('/downloads/edge2-B-back.png');
  console.log('B', JSON.stringify(R.B));

  // C) own listing deleted while its page is open
  const myId = (mine.listings || [])[0]?.id;
  await s.nav(`#/listing/${myId}`, 2000);
  const del = await j(`/api/listings/${myId}`, 'DELETE', null, me.token);
  await sleep(500);
  R.C_before = { del: del.s, text: (await s.evaluate('document.body.innerText')).slice(0, 80).replace(/\n/g, ' | ') };
  await s.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/💬|كلّم/.test(x.textContent||'')); if(b) b.click(); return 'x'})()`);
  await sleep(1800);
  R.C_afterAction = { url: await s.evaluate('location.hash'), toast: await toastTxt(), text: (await s.evaluate('document.body.innerText')).slice(0, 80).replace(/\n/g, ' | ') };
  await s.shot('/downloads/edge2-C-deleted.png');
  console.log('C', JSON.stringify(R.C_before), JSON.stringify(R.C_afterAction));

  // D) offline in chat
  const conv = (await j('/api/listings/1/chat', 'POST', {}, me.token)).j;
  const cid = conv.conversation_id || conv.id;
  await s.nav(`#/chat/${cid}`, 2000);
  await offline(true);
  await s.typeInto('.chat-input input:not([type=file])', 'رسالة والنت قاطع');
  await press('ابعت'); await sleep(2000);
  R.D = { toast: await toastTxt(), msgs: await s.evaluate(`document.querySelectorAll('.msg').length`), field: await s.evaluate(`document.querySelector('.chat-input input:not([type=file])').value`) };
  await s.shot('/downloads/edge2-D-chat-offline.png');
  await offline(false); await sleep(600);
  await press('ابعت'); await sleep(1800);
  R.D_recovered = { toast: await toastTxt(), msgs: await s.evaluate(`document.querySelectorAll('.msg').length`) };
  console.log('D', JSON.stringify(R.D), JSON.stringify(R.D_recovered));

  // E) offline on a favourite tap
  await s.nav('#/browse', 1800);
  await offline(true);
  await s.evaluate(`(()=>{const b=document.querySelector('.fav-btn'); if(b){b.click(); return 'tapped'} return 'no fav btn'})()`);
  await sleep(1800);
  R.E = { toast: await toastTxt(), favs: await s.evaluate(`document.querySelectorAll('.fav-btn.on').length`) };
  await s.shot('/downloads/edge2-E-fav-offline.png');
  await offline(false);
  console.log('E', JSON.stringify(R.E));

  // F) offline at publish
  await pubListing('تست نشر والنت قاطع');
  await offline(true);
  await press('انشر الإعلان'); await sleep(2500);
  R.F = { toast: await toastTxt(), url: await s.evaluate('location.hash'), keptTitle: await s.evaluate(`(()=>{const i=[...document.querySelectorAll('main input')].find(e=>e.value&&e.value.includes('تست')); return i? i.value : 'GONE'})()`) };
  await s.shot('/downloads/edge2-F-publish-offline.png');
  await offline(false);
  console.log('F', JSON.stringify(R.F));
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
fs.writeFileSync('/tmp/edge2.json', JSON.stringify(R, null, 1));
process.exit(0);
