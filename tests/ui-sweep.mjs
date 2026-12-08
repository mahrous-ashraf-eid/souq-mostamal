// UI sweep: opens every screen at 390/768/1280 as visitor, seller and admin; reports console errors, failed requests, horizontal overflow.
// Needs the server running with a built web (npm run build:web) and puppeteer-core + Chrome.  OUT=/tmp/qa/souq node tests/ui-sweep.mjs
import puppeteer from 'puppeteer-core';
const B = process.env.BASE || 'http://localhost:3700', OUT = process.env.OUT || '/tmp/qa/souq';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const issues = [];
const login = async (p, phone, pin) => { const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) })).json(); return r.token; };
const tokSeller = await login(0, '01110000001', '1234'), tokAdmin = await login(0, '01000000000', '0000');
const lst = await (await fetch(B + '/api/listings')).json(); const lid = lst.listings[0].id;
const pages = [['home', '#/'], ['browse', '#/browse'], ['browse-q', '#/browse?q=' + encodeURIComponent('ايفوون')], ['listing', '#/listing/' + lid], ['login', '#/login'], ['safety', '#/safety'], ['prices', '#/prices'], ['wanted', '#/wanted'], ['compare', '#/compare'],
  ['my', '#/my'], ['post', '#/post'], ['chat', '#/chat'], ['notifications', '#/notifications'], ['admin', '#/admin']];
for (const [role, tok] of [['visitor', null], ['seller', tokSeller], ['admin', tokAdmin]].filter(r => !process.env.ROLE || r[0] === process.env.ROLE)) {
  const p = await browser.newPage(); p.on('pageerror', e => issues.push(`${role} pageerror [${global.__pg}] ${String(e).slice(0,60)}`));
  p.on('console', m => { if (m.type() === 'error') issues.push(`${role} console ${m.text().slice(0, 120)}`); });
  p.on('response', r => { if (r.status() >= 500) issues.push(`${role} HTTP ${r.status()} ${r.url()}`); });
  await p.setViewport({ width: 390, height: 844 }); try { await p.goto(B + '/', { waitUntil: 'domcontentloaded', timeout: 20000 }); } catch (e) { issues.push(role + ': initial navigation failed ' + String(e.message).slice(0, 60)); } if (tok) await p.evaluate(t => { localStorage.setItem('souq_token', t); }, tok);
  for (const w of [390, 768, 1280]) {
    await p.setViewport({ width: w, height: 900 });
    for (const [name, hash] of pages) {
      if (role === 'visitor' && ['my', 'post', 'chat', 'notifications', 'admin'].includes(name) && w !== 390) continue;
      global.__pg = name + '@' + w; try { await p.goto('about:blank', { timeout: 10000 }); await p.goto(B + '/' + hash, { waitUntil: 'domcontentloaded', timeout: 20000 }); } catch (e) { issues.push(role + ' ' + name + ' ' + w + ': navigation failed ' + String(e.message).slice(0, 60)); } await new Promise(r => setTimeout(r, 400));
      const ov = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      if (ov) issues.push(`${role} ${name} ${w}: horizontal overflow`);
      if (['home', 'browse-q', 'login', 'admin', 'my', 'listing'].includes(name) || w === 390) await p.screenshot({ path: `${OUT}/${role}-${name}-${w}.png` });
    }
  }
  await p.close();
}
console.log(issues.length ? issues.join('\n') : 'no issues'); await browser.close();
