// Journey A: sign up with a new number, publish, find it, open it. 390px.
import { startServer, startChrome, session, sleep } from './harness.mjs';
const PORT = 38201, CDP = 9311;
const server = await startServer({ port: PORT, dataDir: '/tmp/jdata-a' });
const chrome = await startChrome(CDP, '/tmp/jprofile-a');
const B = `http://127.0.0.1:${PORT}`;
const s = await session({ debugPort: CDP, width: 390, height: 900, scale: 2 });
const log = [];
const step = async (name, fn) => { const before = { c: s.events.console.length, f: s.events.failed.length, e: s.events.errors.length }; const out = await fn(); await sleep(600);
  const st = JSON.parse(await s.state());
  log.push({ step: name, out, state: st, console: s.events.console.slice(before.c), failed: s.events.failed.slice(before.f), pageErrors: s.events.errors.slice(before.e) }); console.log(name, JSON.stringify(st), out === undefined ? '' : JSON.stringify(out).slice(0,120)); };

const phone = '01277001100';
await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(3500);
await step('home 390', async () => { await s.shot('/downloads/j-a1-home.png'); });
await step('open signup', async () => { await s.nav('#/login', 1500); await s.clickText(/حساب جديد/); await sleep(800); await s.shot('/downloads/j-a2-signup.png'); });
await step('fill signup', async () => {
  await s.typeInto('input[type=text], input:not([type])', 'منى التجريبية');
  await s.typeInto('input[placeholder="01xxxxxxxxx"]', phone);
  await s.typeInto('input[type=password]', '482916');
  return await s.clickText(/كود التحقق|ابعت|Send the code/);
});
await sleep(2000);
await step('signup code screen', async () => { await s.shot('/downloads/j-a3-code.png'); });
const code = (await (await fetch(`${B}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) })).json()).demo_code;
await step('enter code', async () => {
  const n = await s.evaluate(`(()=>{const ins=[...document.querySelectorAll('input')]; return ins.length})()`);
  for (let i = 0; i < 4; i++) await s.typeInto(`input[aria-label*="رقم ${i + 1}"], input[data-i="${i}"], .otp input:nth-of-type(${i + 1})`, String(code)[i]);
  const typed = await s.evaluate(`(()=>[...document.querySelectorAll('input')].map(i=>i.value).join(''))()`);
  const c = await s.clickText(/تأكيد|تحقق|سجل|دخول/);
  return { inputs: n, typed, click: c };
});
await sleep(2500);
await step('after signup', async () => { await s.shot('/downloads/j-a4-after-signup.png'); });
await step('go post', async () => { await s.nav('#/post', 2000); await s.shot('/downloads/j-a5-post.png'); });
await step('fill post', async () => {
  await s.typeInto('input[type=text], input:not([type])', 'دراجة هوائية جبلية ٢٦ بوصة');
  await s.typeInto('input[type=number]', '3200');
  const cat = await s.clickText(/موبايلات|أجهزة منزلية|سيارات/);
  return { cat };
});
await step('post filled', async () => { await s.shot('/downloads/j-a6-post-filled.png'); });
const st = await s.state(); console.log('STATE', st);
await s.close(); chrome.kill('SIGKILL'); server.kill('SIGTERM');
import fs from 'node:fs'; fs.writeFileSync('/tmp/journey-a.json', JSON.stringify(log, null, 1));
console.log('LOGGED', log.length);
process.exit(0);
