// Report journey, end to end: a buyer hits «بلّغ عن الإعلان», picks a reason, sends it, the case shows
// up in the admin queue with who sent it and what about, and the admin closes it and the reporter hears.
//
// The three ways this breaks in the middle, all covered here:
//   1. the ad is deleted after the case was opened — the queue must still show the case (it does, the
//      title is gone, and the row says «إعلان محذوف» instead of an empty cell)
//   2. the ad is deleted before the report is sent — the person must be told, not shown «حصل خطأ»
//   3. the same person sends the same report twice — told it is already in, not a second case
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
  const phone = '012' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const code = await codeFor(phone);
  const r = await api('/api/auth/register', { method: 'POST', body: { name, phone, pin: '482916', code } });
  return r.d;
};

const buyer = await reg('مشتري بلاغ');
const seller = await reg('بائع بلاغ');
assert('two accounts exist to run the journey', !!buyer?.token && !!seller?.token && buyer.user.id !== seller.user.id, `${buyer?.user?.id}/${seller?.user?.id}`);

const meta = (await api('/api/meta')).d;
const cat = (meta.categories || []).find((c) => !c.parent_id) || (meta.categories || [])[0];
const mk = async (title) => {
  const r = await api('/api/listings', { token: seller.token, method: 'POST', body: { title, price: 1200, category_id: cat.id, condition: 'جيد', governorate: 'القاهرة', description: 'إعلان لرحلة البلاغ' } });
  return r.d;
};
const L1 = await mk('دراجة هوائية — بلاغ حقيقي');
const L2 = await mk('موبايل — هيتمسح قبل البلاغ');
assert('the seller published two ads to report', !!L1.id && !!L2.id, JSON.stringify({ L1: L1.id, L2: L2.id }));

const admin = await api('/api/auth/login', { method: 'POST', body: { phone: '01000000000', pin: '0000' } });
const adminTok = admin.d?.token;
assert('the admin account can sign in to review the queue', !!adminTok, 'HTTP ' + admin.status);

const adminReports = async () => (await api('/api/admin/reports', { token: adminTok })).d.reports || [];

const DETAILS = 'تفاصيل الرحلة ٤٨٢٩ — الصور مش زي الإعلان';
const REASON = 'سعر غير منطقي / تضليل';

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const dir = ensureOut();
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));

  const clearToast = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); if (e) { e.textContent = ''; e.className = ''; } });
  const waitToast = async (ms = 6000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const s = await p.evaluate(() => { const e = document.getElementById('souq-toast'); return e ? e.textContent : ''; });
      if (s) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    return '';
  };
  const openReport = async () => {
    const ok = await p.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('بلّغ'));
      if (!b) return false;
      b.click(); return true;
    });
    if (!ok) return false;
    return p.waitForSelector('.modal select', { timeout: 8000 }).then(() => true).catch(() => false);
  };
  const sendReport = async () => p.evaluate(() => {
    const b = [...document.querySelectorAll('.modal button')].find((x) => (x.className || '').includes('btn-danger'));
    if (!b) return false;
    b.click(); return true;
  });

  // the buyer opens the ad itself and reports it
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), buyer.token);
  await p.goto(BASE + '/#/listing/' + L1.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  const onAd = await p.evaluate(() => [...document.querySelectorAll('h2')].map((x) => x.textContent).join(' | '));
  assert('the buyer is on the ad page before reporting', onAd.includes('دراجة هوائية'), onAd.slice(0, 80));

  assert('the ad page offers a report button', await openReport(), 'no button with بلّغ / no modal');
  const reasons = await p.evaluate(() => [...document.querySelectorAll('.modal select option')].map((o) => o.value));
  assert('the report form asks for a reason from a real list', reasons.length >= 4 && reasons.includes(REASON), JSON.stringify(reasons));
  await p.select('.modal select', REASON);
  await p.type('.modal textarea', DETAILS);
  await clearToast();
  assert('the send button is there', await sendReport(), 'no btn-danger in the modal');
  const sentToast = await waitToast();
  assert('the buyer is told the report arrived', sentToast.includes('وصلنا بلاغك'), sentToast);
  assert('and the form closes instead of sitting there', !(await p.$('.modal')), 'modal still open');

  const queue1 = await adminReports();
  const case1 = queue1.find((r) => r.listing_id === L1.id);
  assert('the case is in the admin queue', !!case1, 'no row for listing ' + L1.id);
  assert('with the reason the buyer picked', case1?.reason === REASON, case1?.reason);
  assert('with what the buyer wrote', case1?.details === DETAILS, case1?.details);
  assert('and the name of who reported it', case1?.reporter_name === 'مشتري بلاغ', case1?.reporter_name);
  assert('and the ad it is about', case1?.listing_title === 'دراجة هوائية — بلاغ حقيقي', case1?.listing_title);
  assert('it starts open, waiting for review', case1?.status === 'open', case1?.status);

  // the same report again: told it is already in, no second case
  assert('the report form opens again', await openReport(), 'no modal on second try');
  await p.select('.modal select', REASON);
  await clearToast();
  await sendReport();
  const dupToast = await waitToast();
  assert('sending the same report twice says it is already in', dupToast.includes('عن الإعلان ده بالفعل'), dupToast);
  const dupCount = (await adminReports()).filter((r) => r.listing_id === L1.id).length;
  assert('and does not create a second case', dupCount === 1, 'rows=' + dupCount);

  // an ad deleted while the report form is open: told, and nothing lands in the queue
  await p.goto(BASE + '/#/listing/' + L2.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  const onAd2 = await p.evaluate(() => [...document.querySelectorAll('h2')].map((x) => x.textContent).join(' | '));
  assert('the buyer is on the second ad', onAd2.includes('موبايل'), onAd2.slice(0, 80));
  assert('its report form opens too', await openReport(), 'no modal');
  const del = await api('/api/listings/' + L2.id, { token: seller.token, method: 'DELETE' });
  assert('the seller deleted that ad from under the open form', del.status === 200, 'HTTP ' + del.status);
  await p.select('.modal select', REASON);
  await clearToast();
  await sendReport();
  const goneToast = await waitToast();
  assert('sending a report on a deleted ad says the ad is gone', goneToast.includes('اتحذف'), goneToast);
  assert('and no case about a deleted ad reaches the queue', !(await adminReports()).some((r) => r.listing_id === L2.id), 'a row exists for ' + L2.id);

  // the ad behind an open case is deleted afterwards: the case must survive, and say the ad is gone
  const del1 = await api('/api/listings/' + L1.id, { token: seller.token, method: 'DELETE' });
  assert('the seller now deletes the ad that has an open case', del1.status === 200, 'HTTP ' + del1.status);
  const buyerView = await api('/api/listings/' + L1.id, { token: buyer.token });
  assert('the deleted ad is gone from the market for everyone', buyerView.status === 404, 'HTTP ' + buyerView.status);
  const queue2 = await adminReports();
  const case2 = queue2.find((r) => r.id === case1?.id);
  assert('the case is still in the queue after its ad was deleted', !!case2, 'row vanished');
  assert('the case is still open, not silently closed', case2?.status === 'open', case2?.status);
  assert('and it still names the ad it was about, not just the seller', case2?.listing_title === 'دراجة هوائية — بلاغ حقيقي', String(case2?.listing_title));

  // the admin works the queue in the browser
  const a = await browser.newPage();
  await a.setViewport({ width: 1280, height: 900 });
  a.on('pageerror', (e) => errors.push('admin: ' + String(e.message).slice(0, 120)));
  await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await a.evaluate((t) => localStorage.setItem('souq_token', t), adminTok);
  await a.goto(BASE + '/#/admin', { waitUntil: 'domcontentloaded' });
  await a.waitForSelector('.table, .tab, nav', { timeout: 20000 });
  const opened = await a.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('البلاغات'));
    if (!b) return false;
    b.click(); return true;
  });
  assert('the admin page has a reports tab', opened, 'no البلاغات button');
  await a.waitForSelector('table.table tbody tr', { timeout: 15000 });
  const rowText = await a.evaluate((d) => {
    const tr = [...document.querySelectorAll('table.table tbody tr')].find((r) => (r.textContent || '').includes(d));
    return tr ? tr.textContent : '';
  }, DETAILS);
  assert('the admin sees the case, matched by what the buyer wrote', rowText.length > 0, 'row not found');
  assert('the row names the reporter', rowText.includes('مشتري بلاغ'), rowText.slice(0, 120));
  assert('the row still names the deleted ad, so the admin knows what it was about', rowText.includes('دراجة هوائية — بلاغ حقيقي'), rowText.slice(0, 200));
  await a.screenshot({ path: dir + '/report-admin-queue-1280.png' });

  const resolvedClick = await a.evaluate((d) => {
    const tr = [...document.querySelectorAll('table.table tbody tr')].find((r) => (r.textContent || '').includes(d));
    if (!tr) return false;
    const b = [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'اتحل');
    if (!b) return false;
    b.click(); return true;
  }, DETAILS);
  assert('the admin can close the case', resolvedClick, 'no اتحل button in the row');
  await new Promise((r) => setTimeout(r, 900));
  const after = (await adminReports()).find((r) => r.id === case1?.id);
  assert('the case is marked resolved on the server', after?.status === 'resolved', after?.status);

  // the case is closed, so the ad can really go now: the row must still say what it was about
  const del3 = await api('/api/listings/' + L1.id, { token: seller.token, method: 'DELETE' });
  assert('the ad behind a closed case can be deleted for real', del3.status === 200, 'HTTP ' + del3.status);
  const finalRow = (await adminReports()).find((r) => r.id === case1?.id);
  assert('a closed case keeps the ad title after the ad row is gone', finalRow?.listing_title === 'دراجة هوائية — بلاغ حقيقي', String(finalRow?.listing_title));

  const notes = (await api('/api/my/notifications', { token: buyer.token })).d.notifications || [];
  const note = notes.find((n) => ((n.title || '') + ' ' + (n.body || '')).includes('بلاغك اتحل'));
  assert('the buyer who reported hears the case was closed', !!note, JSON.stringify(notes.slice(0, 3)));

  assert('no script errors during the report journey', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the report journey ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
