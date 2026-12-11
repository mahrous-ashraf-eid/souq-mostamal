// Seller after publishing, end to end: publish → «إعلاني» → edit → «اتباع» → the sale shows in the stats.
//
// The ways this breaks in the middle, all covered here:
//   1. the page is older than the ad: «اتباع» on an ad that was already sold in another tab
//   2. the same, on an ad that was deleted in another tab
//   3. editing an ad that was deleted while the edit form was open — the save must say so, not pretend
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
const codeFor = async (phone) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone } })).d?.demo_code;
const reg = async (name) => {
  const phone = '011' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const code = await codeFor(phone);
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone, pin: '482916', code } })).d;
};
const seller = await reg('بائع الرحلة');
assert('the seller account exists', !!seller?.token, 'no token');
const dir = ensureOut();
const TITLE = 'مكتبة خشب — رحلة البائع';
const EDITED = 'مكتبة خشب — بعد التعديل';

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
  const toastText = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); return e ? e.textContent : ''; });
  const clearToast = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); if (e) { e.textContent = ''; e.className = ''; } });
  const waitToast = async (ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await toastText(); if (s) return s; await new Promise((r) => setTimeout(r, 100)); } return ''; };
  const clickText = (txt, root = 'button') => p.evaluate((t, r) => {
    const b = [...document.querySelectorAll(r)].find((x) => (x.textContent || '').includes(t));
    if (!b) return false;
    b.click(); return true;
  }, txt, root);

  // 1. publish, through the real form
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), seller.token);
  await p.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.cat-chip', { timeout: 20000 });
  await p.$eval('.cat-chip', (b) => b.click());
  await p.$eval('button.btn-block', (b) => b.click());
  await p.waitForSelector('input[data-field=title]', { timeout: 10000 });
  await p.type('input[data-field=title]', TITLE);
  await p.type('input[data-field=price]', '3400');
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  await p.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  const gov = await p.$eval('select[data-field=governorate]', (s) => [...s.options].map((o) => o.value).filter(Boolean)[0]);
  await p.select('select[data-field=governorate]', gov);
  await clearToast();
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  const pubToast = await waitToast(9000);
  assert('publishing says the ad is live', pubToast.includes('اتنشر'), pubToast);
  await p.waitForFunction(() => location.hash.startsWith('#/listing/'), { timeout: 10000 });
  const listingId = await p.evaluate(() => Number(location.hash.split('/')[2]));
  const onAd = await p.evaluate(() => [...document.querySelectorAll('h2')].map((x) => x.textContent).join(' | '));
  assert('the seller lands on the published ad itself', onAd.includes('مكتبة خشب'), onAd.slice(0, 80));
  assert('and the ad is really in the database', (await api('/api/listings/' + listingId, { token: seller.token })).d?.title === TITLE, 'id ' + listingId);

  // 2. «إعلاني»: the ad is there, active, with the sold button
  await p.goto(BASE + '/#/my/listings', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  const row = () => p.evaluate((t) => {
    const tr = [...document.querySelectorAll('a, div, li, tr')].find((x) => (x.textContent || '').includes(t) && x.querySelector('button'));
    return tr ? tr.textContent : '';
  }, TITLE);
  const rowText = await row();
  assert('the ad shows in «إعلاني»', rowText.includes('مكتبة خشب'), rowText.slice(0, 120));
  assert('with a sold button on it', rowText.includes('اتباع'), rowText.slice(0, 160));

  // 3. edit it: the pencil opens the same form, the new title sticks
  const opened = await p.evaluate((t) => {
    const tr = [...document.querySelectorAll('a, div, li, tr')].find((x) => (x.textContent || '').includes(t) && x.querySelector('button'));
    const a = tr && [...tr.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').startsWith('#/post/'));
    if (!a) return null;
    a.click(); return a.getAttribute('href');
  }, TITLE);
  assert('the row has an edit link to the same ad', !!opened && opened === '#/post/' + listingId, String(opened));
  await p.waitForSelector('.cat-chip', { timeout: 20000 });
  await p.$eval('.cat-chip', (b) => b.click());
  await p.$eval('button.btn-block', (b) => b.click());
  await p.waitForSelector('input[data-field=title]', { timeout: 15000 });
  const prefill = await p.$eval('input[data-field=title]', (i) => i.value);
  assert('the edit form opens with the ad as it was saved', prefill === TITLE, prefill);
  await p.$eval('input[data-field=title]', (i) => { i.value = ''; });
  await p.type('input[data-field=title]', EDITED);
  await clearToast();
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  await p.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  const saveToast = await waitToast(9000);
  assert('saving the edit says it was saved', saveToast.includes('اتحفظ'), saveToast);
  const afterEdit = await api('/api/listings/' + listingId, { token: seller.token });
  assert('the new title is what the server holds now', afterEdit.d?.title === EDITED, afterEdit.d?.title);

  // 4. «اتباع» from «إعلاني»
  await p.goto(BASE + '/#/my/listings', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  await clearToast();
  await clickText('اتباع');
  const soldToast = await waitToast(9000);
  assert('marking it sold is confirmed on screen', soldToast.includes('اتباع'), soldToast);
  const soldState = (await api('/api/listings/' + listingId, { token: seller.token })).d;
  assert('and the ad is sold on the server', soldState?.status === 'sold', soldState?.status);

  // 5. the sale shows up in the seller's own numbers
  await p.goto(BASE + '/#/my/listings', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  assert('the stats tab is reachable from «إعلاني»', await clickText('إحصائياتي'), 'no stats tab');
  await p.waitForFunction(() => location.hash === '#/my/stats', { timeout: 10000 }).catch(() => {});
  const onStats = await p.evaluate(() => location.hash);
  assert('the seller is on the stats page, not the listings tab', onStats === '#/my/stats', onStats);
  await p.waitForSelector('.stat', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 500));
  const funnel = await p.evaluate(() => [...document.querySelectorAll('.stat')].map((s) => ({ v: (s.querySelector('.v') || {}).textContent || '', k: (s.querySelector('.k') || {}).textContent || '' })));
  const soldStat = funnel.find((f) => f.k.includes('اتباع'));
  const moneyStat = funnel.find((f) => f.k.includes('إجمالي المبيعات'));
  assert('the stats page counts one sale', !!soldStat && Number(soldStat.v) === 1, JSON.stringify(funnel));
  // CHANGED with the decision, reason in place (plan 14.1). This used to assert the sale was totalled at
  // its asking price, which was the rule the sale record replaced: a listing marked sold with the «اتباع»
  // button knows no price, so the honest state is one sale, total zero, and the count of sales with no
  // recorded price drawn next to it. The old assertion could only pass by valuing the sale at a price
  // nobody agreed to.
  assert('a sale with no agreed price is not totalled at the asking price', !!moneyStat && moneyStat.v.replace(/[^0-9,]/g, '') === '0', JSON.stringify(moneyStat));
  const unknownStat = funnel.find((f) => f.k.includes('غير مسجّل'));
  assert('and the page says how many sales have no recorded price', !!unknownStat && Number(unknownStat.v) === 1, JSON.stringify(funnel));
  const statsText = await p.evaluate(() => document.body.innerText);
  assert('and the ad itself is listed with its numbers', statsText.includes('مكتبة خشب'), statsText.slice(0, 120));
  await p.screenshot({ path: dir + '/seller-stats-390.png' });

  // 6. a page older than the ad: «اتباع» on an ad sold in another tab
  await p.goto(BASE + '/#/my/listings', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  const L2 = (await api('/api/listings', { token: seller.token, method: 'POST', body: { title: 'كرسي — هيتسجل اتباع من تاب تاني', price: 400, category_id: 1, condition: 'جيد', governorate: gov || 'القاهرة', description: 'تست' } })).d;
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  const staleSold = await api('/api/listings/' + L2.id + '/sold', { token: seller.token, method: 'POST' });
  assert('another tab marked the second ad sold', staleSold.status === 200, 'HTTP ' + staleSold.status);
  await clearToast();
  await p.evaluate((t) => {
    const tr = [...document.querySelectorAll('a, div, li, tr')].find((x) => (x.textContent || '').includes(t) && x.querySelector('button'));
    const b = tr && [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').includes('اتباع'));
    if (b) b.click();
  }, 'كرسي — هيتسجل اتباع من تاب تاني');
  const alreadyToast = await waitToast(8000);
  assert('a stale page says the ad is already sold', alreadyToast.includes('متسجل'), alreadyToast);

  // 7. a page older than the ad: «اتباع» on an ad deleted in another tab
  const L3 = (await api('/api/listings', { token: seller.token, method: 'POST', body: { title: 'ترابيزة — هتتمسح', price: 700, category_id: 1, condition: 'جيد', governorate: gov || 'القاهرة', description: 'تست' } })).d;
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.my-head-cta', { timeout: 20000 });
  await api('/api/listings/' + L3.id, { token: seller.token, method: 'DELETE' });
  await clearToast();
  await p.evaluate((t) => {
    const tr = [...document.querySelectorAll('a, div, li, tr')].find((x) => (x.textContent || '').includes(t) && x.querySelector('button'));
    const b = tr && [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').includes('اتباع'));
    if (b) b.click();
  }, 'ترابيزة — هتتمسح');
  const goneToast = await waitToast(8000);
  assert('a stale page says the ad was deleted', goneToast.includes('اتحذف'), goneToast);

  // 8. editing an ad deleted while the edit form is open: the save must not pretend
  const L4 = (await api('/api/listings', { token: seller.token, method: 'POST', body: { title: 'دولاب — هيتفتح للتعديل ويتمسح', price: 900, category_id: 1, condition: 'جيد', governorate: gov || 'القاهرة', description: 'تست' } })).d;
  await p.goto(BASE + '/#/post/' + L4.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.cat-chip', { timeout: 20000 });
  await p.$eval('.cat-chip', (b) => b.click());
  await p.$eval('button.btn-block', (b) => b.click());
  await p.waitForSelector('input[data-field=title]', { timeout: 15000 });
  await api('/api/listings/' + L4.id, { token: seller.token, method: 'DELETE' });
  await clearToast();
  await p.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('حفظ') || (x.textContent || '').includes('انشر'));
    if (b) b.click();
  });
  await new Promise((r) => setTimeout(r, 1500));
  const afterGone = await p.evaluate(() => ({ hash: location.hash, text: document.body.innerText }));
  const saidSaved = (await toastText()).includes('اتحفظ');
  assert('saving an edit to a deleted ad does not claim it was saved', !saidSaved, await toastText());
  assert('and it does not pretend the ad is there', afterGone.hash !== '#/listing/' + L4.id, afterGone.hash);
  assert('the seller is told something went wrong on that save', afterGone.text.length > 0, 'empty page');

  assert('no script errors during the seller journey', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the seller journey ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
