import { startServer, startChrome, session, sleep } from './harness.mjs';
const PORT = 38203, CDP = 9313;
const server = await startServer({ port: PORT, dataDir: '/tmp/jdata-fix' });
const chrome = await startChrome(CDP, '/tmp/jprofile-fix');
const B = `http://127.0.0.1:${PORT}`;
const ph = '01277009001';
const code = (await (await fetch(`${B}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: ph }) })).json()).demo_code;
const tok = (await (await fetch(`${B}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'مجرب', phone: ph, pin: '482916', code }) })).json()).token;
for (const [tag, w, h, mobile] of [['m', 390, 900, true], ['t', 768, 1024, false]]) {
  const s = await session({ debugPort: CDP, width: w, height: h, scale: 2, mobile });
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(tok)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/browse', 2000);
  await s.evaluate(`(()=>{const b=[...document.querySelectorAll('.cmp-btn')].slice(0,2); b.forEach(x=>x.click()); return b.length})()`);
  await sleep(1200);
  await s.shot(`/downloads/fix-${tag}-compare.png`);
  console.log(tag, 'compare', await s.state());
  await s.nav('#/post', 1800);
  await s.clickText(/موبايلات|أجهزة|أثاث/); await sleep(600);
  await s.clickText(/التالي/); await sleep(900);
  await s.shot(`/downloads/fix-${tag}-post-step2.png`);
  console.log(tag, 'post', await s.state());
  await s.close();
}
chrome.kill('SIGKILL'); server.kill('SIGTERM'); process.exit(0);
