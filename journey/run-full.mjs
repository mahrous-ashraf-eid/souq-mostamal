import fs from 'node:fs';
import { startServer, startChrome, session, sleep } from './harness.mjs';
const PORT = Number(process.env.JPORT || 38202), CDP = Number(process.env.JCDP || 9312);
const W = Number(process.env.JW || 390), H = Number(process.env.JH || 900);
const TAG = process.env.JTAG || 'm';
const server = await startServer({ port: PORT, dataDir: `/tmp/jdata-${TAG}` });
const chrome = await startChrome(CDP, `/tmp/jprofile-${TAG}`);
const B = `http://127.0.0.1:${PORT}`;
const s = await session({ debugPort: CDP, width: W, height: H, scale: 2, mobile: W < 700 });
const log = [];
let n = 0;
const shot = async (name) => s.shot(`/downloads/j-${TAG}-${String(++n).padStart(2, '0')}-${name}.png`);
const step = async (name, fn) => {
  const before = { c: s.events.console.length, f: s.events.failed.length, e: s.events.errors.length };
  let out; try { out = await fn(); } catch (err) { out = 'THREW ' + err.message; }
  await sleep(700);
  const st = JSON.parse(await s.state());
  const rec = { step: name, out, state: st, console: s.events.console.slice(before.c), failed: s.events.failed.slice(before.f), pageErrors: s.events.errors.slice(before.e) };
  log.push(rec);
  console.log(`[${name}]`, JSON.stringify(st), out === undefined ? '' : JSON.stringify(out).slice(0, 140), rec.failed.length ? 'FAILED:' + rec.failed.join(',') : '', rec.console.length ? 'CONSOLE:' + rec.console[0] : '');
  return out;
};
const phone = '0127700' + String(1000 + Math.floor(Math.random() * 8000));
const title = 'دراجة هوائية جبلية ٢٦ بوصة';

await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(3500);
await step('home', async () => shot('home'));

await step('signup form', async () => {
  await s.nav('#/login', 1200);
  await s.clickText(/حساب جديد/); await sleep(700);
  await s.typeInto('input:not([type=password]):not([type=number])', 'منى التجريبية');
  await s.typeInto('input[placeholder="01xxxxxxxxx"]', phone);
  await s.typeInto('input[type=password]', '482916');
  return await s.clickText(/ابعت كود التحقق/);
});
await sleep(1800);
await step('code + register', async () => {
  const code = (await (await fetch(`${B}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) })).json()).demo_code;
  await s.typeInto('input[placeholder="0000"]', String(code));
  const r = await s.clickText(/^اعمل الحساب$/);
  return { code, click: r };
});
await sleep(2200);
await step('recovery code screen', async () => shot('recovery'));
await step('confirm recovery', async () => { const r = await s.clickText(/حفظت الكود|حفظت|متابعة/); await sleep(1800); return r; });
await step('logged in', async () => shot('after-signup'));

await step('post step1', async () => {
  await s.nav('#/post', 1800);
  await s.typeInto('input:not([type=number])', title);
  const c = await s.clickText(/موبايلات|أجهزة|أثاث|سيارات/);
  return c;
});
await step('post next 1', async () => { const r = await s.clickText(/التالي/); await sleep(900); return r; });
await step('post step2 fill', async () => {
  await s.typeInto('input[type=number]', '3200');
  await s.typeInto('textarea', 'دراجة بحالة ممتازة، استخدام خفيف، معاينة في القاهرة.');
  return await s.clickText(/التالي/);
});
await sleep(900);
await step('post step3', async () => {
  await s.evaluate(`(()=>{const sel=document.querySelector('select'); if(!sel) return 'no select'; const i=[...sel.options].findIndex(o=>o.value); sel.selectedIndex=i; sel.dispatchEvent(new Event('change',{bubbles:true})); return 'gov '+sel.value})()`);
  await sleep(400);
  return await shot('post-step3');
});
await step('publish', async () => { const r = await s.clickText(/نشر الإعلان|انشر|^انشر$/); await sleep(2500); return r; });
await step('after publish', async () => shot('after-publish'));

await step('search it', async () => {
  await s.nav('#/browse', 1500);
  await s.typeInto('input[type=search], .searchbar input, input[placeholder*="بحث"]', 'دراجة');
  await sleep(1400);
  return await shot('search');
});
await step('open first result', async () => {
  const r = await s.evaluate(`(()=>{const a=[...document.querySelectorAll('main a[href*="#/listing/"]')][0]; if(!a) return 'no card'; a.click(); return a.getAttribute('href')})()`);
  await sleep(1800); return r;
});
await step('listing page', async () => shot('listing'));
await step('favourite from card', async () => {
  await s.nav('#/browse', 1400);
  const r = await s.evaluate(`(()=>{const b=document.querySelector('main .fav-btn'); if(!b) return 'no fav-btn'; b.click(); return 'clicked fav';})()`);
  await sleep(900); return r;
});
await step('favourite shot', async () => shot('favourited'));

await step('chat', async () => {
  await s.nav('#/browse', 1400);
  await s.evaluate(`(()=>{const a=[...document.querySelectorAll('main a[href*="#/listing/"]')][2]; if(a) a.click(); return 'opened';})()`);
  await sleep(1800);
  const r = await s.clickText(/كلّم البائع/); await sleep(2200);
  await s.typeInto('textarea, input[placeholder*="رسال"]', 'السلام عليكم، الدراجة لسه متاحة؟');
  const snd = await s.clickText(/^ابعت$|إرسال|send/i);
  await sleep(1500);
  return { r, snd };
});
await step('chat shot', async () => shot('chat'));

await step('compare', async () => {
  await s.nav('#/browse', 1600);
  const r = await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.cmp-btn')].slice(0,2); if(b.length<2) return 'only '+b.length+' compare buttons'; b.forEach(x=>x.click()); return 'added 2';})()`);
  await sleep(1200);
  const go = await s.evaluate(`(()=>{const a=document.querySelector('a[href="#/compare"]'); if(a){a.click(); return 'opened compare'} return 'no compare link'})()`);
  await sleep(1800);
  return { r, go };
});
await step('compare shot', async () => shot('compare'));

await step('report', async () => {
  await s.nav('#/browse', 1200);
  await s.evaluate(`(()=>{const a=[...document.querySelectorAll('main a[href*="#/listing/"]')][0]; if(a) a.click(); return 'opened'})()`);
  await sleep(1800);
  const r = await s.clickText(/بلّغ|بلغ|إبلاغ/); await sleep(900);
  return r;
});
await step('report form', async () => shot('report-form'));
await step('report submit', async () => { const r = await s.clickText(/إرسال البلاغ|ابعت البلاغ|تأكيد/); await sleep(1200); return r; });
await step('report done', async () => shot('report-done'));

const admin = (await (await fetch(`${B}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '01000000000', pin: '0000' }) })).json()).token;
await step('admin reports', async () => {
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(admin)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/admin', 2000);
  await s.clickText(/البلاغات/); await sleep(1500);
  return await shot('admin-reports');
});
await step('admin resolve', async () => {
  const r = await s.evaluate(`(()=>{const b=[...document.querySelectorAll('main button')].find(x=>x.textContent.trim()==='اتحل'); if(!b) return 'no resolve button'; b.click(); return 'clicked resolve';})()`);
  await sleep(1200); return r;
});
await step('admin after', async () => shot('admin-after'));

await s.close(); chrome.kill('SIGKILL'); server.kill('SIGTERM');
fs.writeFileSync(`/tmp/journey-${TAG}.json`, JSON.stringify(log, null, 1));
console.log('STEPS', log.length);
process.exit(0);
