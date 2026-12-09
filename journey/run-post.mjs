import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4786, DBG = 9465;
const dataDir = '/tmp/jdata-post', profile = '/tmp/jprofile-post';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const me = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const dump = async (tag) => {
  const d = await s.evaluate(`JSON.stringify([...document.querySelectorAll('main input,main select,main textarea')].map(e=>({t:e.tagName,ty:e.type,ph:e.placeholder||'',lbl:(e.closest('.field')?.querySelector('label')?.innerText||'').slice(0,20),v:(e.value||'').slice(0,20)})))`);
  console.log(tag, d);
};
const setFile = async (path) => {
  const doc = await s.send('DOM.getDocument', { depth: -1 });
  const q = await s.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
  const r = await s.send('DOM.setFileInputFiles', { files: [path], nodeId: q.nodeId });
  return 'set ' + JSON.stringify(r || 'ok');
};
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(me.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/post', 1800);
  await dump('step1');
  console.log('cat:', await s.clickText(/موبايلات|📱/));
  await sleep(500);
  console.log('file:', await setFile('/tmp/test-photo.jpg'));
  await sleep(1200);
  console.log('thumbs:', await s.evaluate(`document.querySelectorAll('.img-thumb').length`));
  await s.shot('/downloads/post-1.png');
  console.log('next:', await s.clickText(/التالي/));
  await sleep(1000);
  await dump('step2');
  await s.shot('/downloads/post-2.png');
  const inputs = await s.evaluate(`JSON.stringify([...document.querySelectorAll('main input')].map((e,i)=>({i,ty:e.type,ph:e.placeholder||''})))`);
  console.log('inputs', inputs);
  // title = first text input
  console.log('title:', await s.typeInto('main input[type=text]', 'آيفون 13 نضيف للبيع'));
  const nums = await s.evaluate(`document.querySelectorAll('main input[type=number]').length`);
  console.log('number inputs:', nums);
  console.log('price:', await s.typeInto('main input[type=number]', '12000'));
  console.log('desc:', await s.typeInto('main textarea', 'آيفون 13، البطارية 88%، معاه الكارتونة.'));
  await s.shot('/downloads/post-2-filled.png');
  console.log('next2:', await s.clickText(/التالي/));
  await sleep(1000);
  await dump('step3');
  await s.shot('/downloads/post-3.png');
  const sel = await s.evaluate(`JSON.stringify([...document.querySelectorAll('main select')].map((e,i)=>({i,lbl:(e.closest('.field')?.querySelector('label')?.innerText||'').slice(0,15),opts:e.options.length})))`);
  console.log('selects', sel);
  console.log('publish disabled before gov:', await s.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/انشر|نشر/.test(x.textContent||'')); return b? b.disabled : 'no-btn'})()`));
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
process.exit(0);
