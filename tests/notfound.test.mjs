import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const p = await b.newPage(); await p.setViewport({ width: 768, height: 900 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
let bad = 0;
for (const h of ['#/', '#/nope', '#/listing/999999', '#/seller/999999', '#/my/zzz']) {
  await p.goto('about:blank'); await p.goto('http://localhost:3700/' + h, { waitUntil: 'networkidle0' });
  const txt = await p.evaluate(() => document.body.innerText.length);
  console.log(h, 'text length', txt); if (txt < 40) bad++;
  if (h === '#/nope') { await p.screenshot({ path: '/tmp/qa/souq/notfound-768.png' }); if (!(await p.$('[role=alert] .btn'))) bad++; }
}
console.log('page errors', errs.length); await b.close(); process.exit(bad || errs.length ? 1 : 0);
