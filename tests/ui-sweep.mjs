// UI sweep: opens every screen at 390/768/1280 as visitor, seller and admin and reports, per role and
// width: a blank screen (the React #310 failure mode: #root with zero children), a console error, a
// 5xx response, or horizontal overflow. Screenshots go to OUT, which this script creates itself.
//
// It is an assertion now, not a report: any problem exits 1, so `npm run test:all` cannot go green
// over a blank page. Run alone with: node tests/ui-sweep.mjs (needs a running server + web/dist).
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, shotPath, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
let failed = 0;
const assert = (name, ok, detail) => { if (!check(name, ok, detail)) failed++; return ok; };

const login = async (phone, pin) => {
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) });
  const d = await r.json().catch(() => ({}));
  if (!d.token) throw new Error(`login ${phone} -> HTTP ${r.status}`);
  return d.token;
};

const tokSeller = await login('01110000001', '1234').catch((e) => { assert('seller can log in', false, e.message); return null; });
const tokAdmin = await login('01000000000', '0000').catch((e) => { assert('admin can log in', false, e.message); return null; });
assert('seller can log in', !!tokSeller, 'no token');
assert('admin can log in', !!tokAdmin, 'no token');

const lst = await (await fetch(BASE + '/api/listings')).json().catch(() => ({}));
const lid = lst?.listings?.[0]?.id;
if (!assert('the database has a listing to open', !!lid, 'GET /api/listings returned nothing')) {
  await browser.close(); exitOnFailure(failed);
}

const pages = [['home', '#/'], ['browse', '#/browse'], ['browse-q', '#/browse?q=' + encodeURIComponent('ايفوون')],
  ['listing', '#/listing/' + lid], ['login', '#/login'], ['safety', '#/safety'], ['prices', '#/prices'],
  ['wanted', '#/wanted'], ['compare', '#/compare'], ['my', '#/my'], ['post', '#/post'], ['chat', '#/chat'],
  ['notifications', '#/notifications'], ['admin', '#/admin']];
const authOnly = ['my', 'post', 'chat', 'notifications', 'admin'];

const roles = [['visitor', null], ['seller', tokSeller], ['admin', tokAdmin]].filter((r) => !process.env.ROLE || r[0] === process.env.ROLE);
for (const [role, tok] of roles) {
  const p = await browser.newPage();
  const problems = [];
  let at = 'start';
  p.on('pageerror', (e) => problems.push(`${at}: page error ${String(e).slice(0, 80)}`));
  p.on('console', (m) => { if (m.type() === 'error') problems.push(`${at}: console error ${m.text().slice(0, 100)}`); });
  p.on('response', (r) => { if (r.status() >= 500) problems.push(`${at}: HTTP ${r.status()} ${r.url()}`); });
  await p.setViewport({ width: 390, height: 844 });
  try { await p.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 20000 }); } catch (e) { problems.push('initial navigation failed: ' + e.message.slice(0, 80)); }
  if (tok) await p.evaluate((t) => { localStorage.setItem('souq_token', t); }, tok);
  for (const w of [390, 768, 1280]) {
    await p.setViewport({ width: w, height: 900 });
    problems.length = 0;
    let opened = 0;
    for (const [name, hash] of pages) {
      at = `${name}@${w}`;
      try { await p.goto('about:blank', { timeout: 10000 }); await p.goto(BASE + '/' + hash, { waitUntil: 'domcontentloaded', timeout: 20000 }); }
      catch (e) { problems.push(`${at}: navigation failed ${e.message.slice(0, 60)}`); continue; }
      await new Promise((r) => setTimeout(r, 400));
      opened++;
      const state = await p.evaluate(() => ({
        blank: (document.querySelector('#root')?.children.length || 0) === 0,
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      }));
      if (state.blank) problems.push(`${at}: blank screen (#root has no children)`);
      if (state.overflow) problems.push(`${at}: horizontal overflow`);
      if (['home', 'browse-q', 'login', 'admin', 'my', 'listing'].includes(name) || w === 390) {
        await p.screenshot({ path: shotPath(`${role}-${name}-${w}.png`) });
      }
    }
    // The visitor is sent to the login screen on the signed-in-only pages, so those are covered by
    // the seller and admin passes; the count says how many screens this pass actually opened.
    assert(`${role} @${w}: ${opened} screens clean`, problems.length === 0, problems.slice(0, 4).join(' | '));
  }
  await p.close();
}
await browser.close();
exitOnFailure(failed);
