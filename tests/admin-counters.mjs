// The admin overview counters: a hidden ad and a deleted ad are different questions, and the total
// lives on its own line. Two things are worth a test here:
//   1. the cards read the real fields the server sends (hidden+rejected, deleted, and the sum)
//   2. a server that does not send the two newer fields yet still renders three cards at 0, never
//      "undefined" - an older API and a newer screen have to survive meeting each other
//   node test/with-server.cjs tests/admin-counters.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { spawnServerOnce } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-counters-'));
const env = { ...process.env, SOUQ_DB: path.join(dir, 'souq.db'), SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1', SOUQ_API_LIMIT: '100000' };
fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });
ok('the demo database seeds', seeded.status === 0, String(seeded.stderr).slice(0, 200));

const { child, base } = await spawnServerOnce({ spawn, env, cwd: ROOT });
const api = async (p, method = 'GET', body, token) => {
  const h = {}; if (body) h['Content-Type'] = 'application/json'; if (token) h.Authorization = `Bearer ${token}`;
  const r = await fetch(base + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};

let browser;
try {
  const login = await api('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
  ok('the seeded admin signs in', login.s === 200 && !!login.j?.token, JSON.stringify(login.j).slice(0, 120));
  const token = login.j.token;
  const stats = (await api('/api/admin/stats', 'GET', null, token)).j;
  ok('the stats answer carries the three fields', ['listings_hidden', 'listings_deleted', 'listings_off_feed'].every((k) => typeof stats?.[k] === 'number'), JSON.stringify(Object.keys(stats || {})).slice(0, 200));
  ok('the sum equals hidden + deleted', stats.listings_off_feed === stats.listings_hidden + stats.listings_deleted, `${stats.listings_off_feed} vs ${stats.listings_hidden}+${stats.listings_deleted}`);

  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument((t) => localStorage.setItem('souq_token', t), token);
  await page.goto(base + '/#/admin', { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 1200));

  const readCards = () => page.evaluate(() => {
    const cards = [...document.querySelectorAll('.stats .stat')].map((el) => ({ v: el.querySelector('.v')?.textContent.trim(), k: el.querySelector('.k')?.textContent.trim() }));
    const total = document.querySelector('.off-feed-total')?.textContent.trim() || '';
    return { cards, total, body: document.body.innerText };
  });

  const real = await readCards();
  const card = (label) => real.cards.find((c) => (c.k || '').includes(label));
  ok('there is a hidden-or-rejected card with the server number', card('مخفي')?.v === String(stats.listings_hidden), JSON.stringify(card('مخفي')));
  ok('there is a deleted card with the server number', card('محذوف')?.v === String(stats.listings_deleted), JSON.stringify(card('محذوف')));
  ok('the total is its own line, not a card', !!real.total && real.cards.every((c) => !c.k.includes('إجمالي')), real.total);
  ok('the total line carries the sum', real.total.includes(String(stats.listings_off_feed)), real.total);
  ok('no card renders undefined or NaN', !/undefined|NaN/.test(real.cards.map((c) => c.v).join(' ')), JSON.stringify(real.cards.map((c) => c.v)));

  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (!req.url().includes('/api/admin/stats')) return req.continue();
    const older = { ...stats };
    delete older.listings_deleted;
    delete older.listings_off_feed;
    req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(older) });
  });
  await page.reload({ waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 1200));
  const older = await readCards();
  const oldCard = (label) => older.cards.find((c) => (c.k || '').includes(label));
  ok('an older API still renders the deleted card', !!oldCard('محذوف'), JSON.stringify(older.cards.map((c) => c.k)));
  ok('and it reads 0, not undefined', oldCard('محذوف')?.v === '0', JSON.stringify(oldCard('محذوف')));
  // `/0/` also passes on "10" and "100": the label says the total IS zero, so the assertion has to
  // say that zero is the only number on the line.
  const totalDigits = (String(older.total).match(/\d+/g) || []).join(',');
  ok('the total line reads 0 too', totalDigits === '0' && !/undefined|NaN/.test(older.total), `${older.total} (numbers on the line: ${totalDigits || 'none'})`);
  ok('three counters survive a payload without the new fields', ['مخفي', 'محذوف'].every((l) => !!oldCard(l)) && !!older.total, JSON.stringify(older.cards.map((c) => c.k)));
  ok('nothing on the page says undefined', !/undefined|NaN/.test(older.body), older.body.slice(0, 160));
} finally {
  if (browser) await browser.close();
  try { child.kill('SIGTERM'); } catch { }
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
if (fail) process.exit(1);
