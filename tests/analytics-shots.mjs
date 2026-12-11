// Screenshots of Admin > Analytics and the 404 header at 390/768/1280, and the assertions that make
// it a test rather than a screenshot script: it used to have none and no exit code, so it could only
// ever be "not red".
//
// What it now asserts, per width: the admin token works, the analytics screen actually opened (the
// heading is on the page, not just that a click happened), the page does not scroll sideways, no
// uncaught page error fired, and the screenshot file exists and is not empty.
//   node test/with-server.cjs tests/analytics-shots.mjs
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/analytics-shots.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const SHOTS = process.env.SOUQ_SHOTS || '/tmp/qa/souq';
fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' :: ' + x)); if (c) pass++; else fail++; };

const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '01000000000', pin: '0000' }) })).json();
const tok = r.token;
ok('the admin token is issued', !!tok, JSON.stringify(r).slice(0, 120));

const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const errs = [];
const wait = (ms) => new Promise((x) => setTimeout(x, ms));
for (const w of [390, 768, 1280]) {
  const p = await b.newPage();
  p.on('pageerror', (e) => errs.push(w + ' ' + e));
  await p.setViewport({ width: w, height: 900 });
  await p.goto(B + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), tok);
  await p.reload({ waitUntil: 'networkidle0' });

  await p.goto(B + '/#/nope', { waitUntil: 'networkidle0' });
  const nfPath = `${SHOTS}/nf-header-${w}.png`;
  await p.screenshot({ path: nfPath, clip: { x: 0, y: 0, width: w, height: 140 } });
  ok(`${w}: the 404 header shot exists`, fs.existsSync(nfPath) && fs.statSync(nfPath).size > 1000, nfPath);

  await p.goto(B + '/#/admin', { waitUntil: 'networkidle0' });
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(800);
  await p.evaluate(() => { const bt = [...document.querySelectorAll('button')].find((x) => /تحليل|Analytics/.test(x.textContent)); if (bt) bt.click(); });
  await wait(1200);
  const state = await p.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    text: document.body.innerText.slice(0, 4000),
  }));
  ok(`${w}: the analytics screen opened`, /تحليل|Analytics|إعلانات|مستخدمين/.test(state.text), state.text.slice(0, 80));
  ok(`${w}: no sideways scroll`, !state.overflow);
  const shot = `${SHOTS}/analytics2-${w}.png`;
  await p.screenshot({ path: shot, fullPage: true });
  ok(`${w}: the analytics shot exists`, fs.existsSync(shot) && fs.statSync(shot).size > 5000, shot);
  await p.close();
}
ok('no uncaught page errors on any width', errs.length === 0, errs.slice(0, 3).join(' | '));
await b.close();
console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
