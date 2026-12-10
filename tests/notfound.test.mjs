import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
// The harness starts a server on a free port and passes it in BASE (test/with-server.cjs).
// Hard-coding 3700 made this script fail against every harness run, and its screenshot
// path assumed a directory that does not exist here.
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/notfound.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const SHOTS = process.env.SOUQ_SHOTS || '/tmp/qa/souq';
fs.mkdirSync(SHOTS, { recursive: true });
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 768, height: 900 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
let bad = 0, pass = 0;
for (const h of ['#/', '#/nope', '#/listing/999999', '#/seller/999999', '#/my/zzz']) {
  await p.goto('about:blank'); await p.goto(B + '/' + h, { waitUntil: 'networkidle0' });
  const txt = await p.evaluate(() => document.body.innerText.length);
  console.log(h, 'text length', txt); if (txt < 40) { bad++; console.log('FAIL', h, 'rendered only', txt, 'chars'); } else pass++;
  if (h === '#/nope') { await p.screenshot({ path: SHOTS + '/notfound-768.png' }); if (!(await p.$('[role=alert] .btn'))) { bad++; console.log('FAIL #/nope has no recovery button in [role=alert]'); } else pass++; }
}
console.log('page errors', errs.length);
// The gate reads a number, not a pile of lines. One assertion per route (it rendered something), one
// for the not-found page's recovery button, one for a clean console.
if (errs.length) { bad++; console.log('FAIL', errs.length, 'page errors:', errs[0]); } else pass++;
console.log(`SUMMARY passed=${pass} failed=${bad}`);
await b.close(); process.exit(bad || errs.length ? 1 : 0);
