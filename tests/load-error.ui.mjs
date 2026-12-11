// P0-5: a failed request must never read as «مفيش إعلانات».
//
// Browse.jsx used to catch every failure into `{listings: [], count: 0}`, so a dropped connection
// printed the empty state and sent the buyer off to widen a search that never ran. The code now
// keeps an error apart from an empty result and offers a retry. This proves it where the person
// sees it: the request is blocked at the network layer, then unblocked and retried.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));

  let block = true;
  await p.setRequestInterception(true);
  p.on('request', (r) => {
    if (block && r.url().includes('/api/listings')) return r.abort('failed');
    return r.continue();
  });

  const errPanel = async () => p.evaluate(() => {
    const el = document.querySelector('.panel[role=alert]');
    return el ? el.innerText : '';
  });
  const cards = () => p.evaluate(() => document.querySelectorAll('a[href^="#/listing/"]').length);

  // --- browse, with the listings request failing
  await p.goto(BASE + '/#/browse', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => !!document.querySelector('.panel[role=alert]'), { timeout: 15000 }).catch(() => {});
  const browseErr = await errPanel();
  const browseEmpty = await p.evaluate(() => document.body.innerText.includes('مفيش نتايج') || document.body.innerText.includes('مفيش إعلانات'));
  assert('a failed browse request shows the load error', browseErr.includes('مش قادرين نجيب الإعلانات'), browseErr.slice(0, 160));
  assert('it does not claim there are no ads', !browseErr.includes('مفيش'), browseErr.slice(0, 160));
  assert('the empty state is not what the buyer sees', browseEmpty === false, String(browseEmpty));
  assert('the error offers a retry', await p.evaluate(() => !!document.querySelector('.panel[role=alert] button')), '');

  // --- the connection comes back and the retry loads real listings
  block = false;
  await p.evaluate(() => document.querySelector('.panel[role=alert] button').click());
  await p.waitForFunction(() => document.querySelectorAll('a[href^="#/listing/"]').length > 0, { timeout: 15000 }).catch(() => {});
  assert('retrying after the failure loads the listings', (await cards()) > 0, String(await cards()));
  assert('the error panel goes away once the listings load', (await errPanel()) === '', (await errPanel()).slice(0, 80));

  // --- the same on home
  block = true;
  await p.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => !!document.querySelector('.panel[role=alert]'), { timeout: 15000 }).catch(() => {});
  const homeErr = await errPanel();
  assert('a failed home request shows the load error too', homeErr.includes('مش قادرين نجيب الإعلانات'), homeErr.slice(0, 160));
  block = false;
  await p.evaluate(() => { const b = document.querySelector('.panel[role=alert] button'); if (b) b.click(); });
  await p.waitForFunction(() => document.querySelectorAll('a[href^="#/listing/"]').length > 0, { timeout: 15000 }).catch(() => {});
  assert('home recovers on retry', (await cards()) > 0, String(await cards()));

  assert('no script errors while the network was failing', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the load-error check ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
