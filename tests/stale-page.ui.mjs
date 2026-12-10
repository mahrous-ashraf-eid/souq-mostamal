// A seller's page that sat open while the ad moved on. Three normal cases, all through the real UI:
//   1. «اتباع» pressed on a page that still thinks the ad is active, after another tab sold and relisted it
//   2. «إعادة نشر» pressed on a page that still shows the ad sold on an older cycle, after it sold again
//   3. an ad whose page was opened before it ever had a cycle: the first «اتباع» must still work
// Each stale request must change nothing: no status, no sale row, no counter.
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
  const phone = '0127' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const code = await codeFor(phone);
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone, pin: '482916', code } })).d;
};
const seller = await reg('بائع الصفحة القديمة');
assert('the seller account exists', !!seller?.token, 'no token');
const cat = (await api('/api/meta')).d.categories[0].id;
const publish = async (title, price) => {
  const r = await api('/api/listings', { token: seller.token, method: 'POST', body: { title, price, category_id: cat, condition: 'جيد', governorate: 'الغربية', city: 'المحلة', description: 'وصف كافٍ للإعلان', listing_type: 'sale' } });
  assert('published ' + title, r.status === 201 || r.status === 200, 'HTTP ' + r.status);
  return r.d.id;
};
const A = await publish('مكنسة كهربا — صفحة قديمة', 2500);
const C = await publish('كوبايات — أول بيع من صفحة قديمة', 600);
const deals = async () => (await api('/api/users/' + seller.user.id, { token: seller.token })).d?.deals_completed ?? null;
const listing = async (id) => (await api('/api/listings/' + id, { token: seller.token })).d;

const dir = ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const toastText = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); return e ? e.textContent : ''; });
  const clearToast = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); if (e) { e.textContent = ''; e.className = ''; } });
  const waitToast = async (ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await toastText(); if (s) return s; await new Promise((r) => setTimeout(r, 100)); } return ''; };
  const pressIn = (title, label) => p.evaluate((t, l) => {
    const tr = [...document.querySelectorAll('a, div, li, tr')].find((x) => (x.textContent || '').includes(t) && x.querySelector('button'));
    const b = tr && [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').includes(l));
    if (!b) return false;
    b.click(); return true;
  }, title, label);
  const openMy = async () => {
    // a hash-only goto can leave the previous render in place, so the page is reloaded explicitly: this test
    // is about what a page loaded at a given moment sends, so it must really be loaded at that moment
    await p.goto(BASE + '/#/my/listings', { waitUntil: 'domcontentloaded' });
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.my-head-cta', { timeout: 20000 });
    await p.waitForFunction(() => document.body.textContent.includes('مكنسة كهربا'), { timeout: 15000 });
  };
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), seller.token);

  // 1. the page thinks the ad is active; another tab sold it and relisted it
  await openMy();
  const before = await listing(A);
  assert('the page opened on an active ad', before.status === 'active', before.status);
  const sold1 = await api('/api/listings/' + A + '/sold', { token: seller.token, method: 'POST' });
  const rep = await api('/api/listings/' + A + '/repost', { token: seller.token, method: 'POST' });
  assert('another tab sold and relisted it', sold1.status === 200 && rep.status === 200 && rep.d.cycle !== before.sale_cycle, JSON.stringify(rep.d));
  const dealsBefore = await deals();
  const revBefore = (await api('/api/my/analytics', { token: seller.token })).d.revenue;
  await clearToast();
  const pressed = await pressIn('مكنسة كهربا', 'اتباع');
  assert('the stale page still offers اتباع', pressed === true);
  const staleToast = await waitToast();
  assert('the stale اتباع says the page is old', staleToast.includes('قديمة'), staleToast);
  const after = await listing(A);
  const revAfter = (await api('/api/my/analytics', { token: seller.token })).d.revenue;
  assert('the stale request changed no state: still active on the relisted cycle',
    after.status === 'active' && Number(after.sale_cycle) === Number(rep.d.cycle), `${after.status} cycle ${after.sale_cycle}`);
  assert('and it wrote no sale and moved no counter',
    Number(revAfter.sold_count) === Number(revBefore.sold_count) && Number(revAfter.sold_total) === Number(revBefore.sold_total)
      && (await deals()) === dealsBefore,
    `${JSON.stringify(revBefore)} -> ${JSON.stringify(revAfter)}`);

  // 2. the page shows the ad sold on cycle 2; another tab relisted it and sold it again
  const sold2 = await api('/api/listings/' + A + '/sold', { token: seller.token, method: 'POST' });
  assert('the second sale went through', sold2.status === 200, 'HTTP ' + sold2.status);
  await openMy();
  await p.waitForFunction((t) => document.body.textContent.includes('إعادة نشر'), { timeout: 15000 }, 'إعادة نشر');
  const rep2 = await api('/api/listings/' + A + '/repost', { token: seller.token, method: 'POST' });
  const sold3 = await api('/api/listings/' + A + '/sold', { token: seller.token, method: 'POST' });
  assert('another tab relisted and sold it again', rep2.status === 200 && sold3.status === 200, `${rep2.status}/${sold3.status}`);
  await clearToast();
  const pressedRepost = await pressIn('مكنسة كهربا', 'إعادة نشر');
  assert('the stale page still offers إعادة نشر', pressedRepost === true);
  const repostToast = await waitToast();
  assert('the stale repost says the page is old', repostToast.includes('قديمة'), repostToast);
  const afterRepost = await listing(A);
  assert('the stale repost left the listing sold on the newest cycle',
    afterRepost.status === 'sold' && Number(afterRepost.sale_cycle) === Number(rep2.d.cycle), `${afterRepost.status} cycle ${afterRepost.sale_cycle}`);

  // 3. an ad whose page was opened before it ever had a cycle: the first sale still works
  await openMy();
  await clearToast();
  const pressedC = await pressIn('كوبايات', 'اتباع');
  assert('the first اتباع is offered on a page opened before any cycle existed', pressedC === true);
  const firstToast = await waitToast();
  assert('and it goes through normally', firstToast.includes('اتعلم'), firstToast);
  const c = await listing(C);
  assert('the ad is sold and carries a cycle', c.status === 'sold' && c.sale_cycle !== null, `${c.status} cycle ${c.sale_cycle}`);
} finally {
  await browser.close();
}
if (failed) console.error(`FAILED ${failed} of the stale-page checks`);
exitOnFailure(failed);
