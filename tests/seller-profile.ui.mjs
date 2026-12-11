// The public seller page, as a stranger sees it: #/seller/<id> with no token in the browser.
//
// ui-sweep opens this URL and says it does not crash. That is not the question this page raises. A
// profile page is the one screen that shows one person's record to everybody else, so the two things
// worth a journey are:
//   1. it renders the real seller (name, the ad they published) for a visitor who is not signed in
//   2. it shows nothing that belongs to the account and not to the shopfront - no phone number, no
//      email, no token - in the page or in the JSON behind it
// and one more, because a bad id is the input a stranger controls:
//   3. an id that does not exist shows the empty state, not a crash or a blank page
//   node test/with-server.cjs tests/seller-profile.ui.mjs
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (p, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};

const phone = '011' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const code = (await api('/api/auth/otp/start', { method: 'POST', body: { phone } })).d?.demo_code;
const reg = await api('/api/auth/register', { method: 'POST', body: { name: 'بائع الملف العام', phone, pin: '482917', code } });
assert('the seller account exists', !!reg.d?.token, JSON.stringify(reg.d).slice(0, 160));
const sellerId = reg.d?.user?.id;
const token = reg.d?.token;

const TITLE = 'دراجة هوائية — ملف البائع';
const pub = await api('/api/listings', { method: 'POST', token, body: { title: TITLE, description: 'حالة جيدة جدا، استعمال خفيف، ومعه القفل.', price: 1500, category_id: 1, governorate: 'الغربية' } });
assert('the seller published an ad', pub.status === 201 || pub.status === 200, `${pub.status} ${JSON.stringify(pub.d).slice(0, 160)}`);

// the JSON behind the page, fetched as a stranger would
const raw = await fetch(BASE + `/api/users/${sellerId}/ratings`);
const rawText = await raw.text();
assert('the profile JSON answers without a token', raw.status === 200, String(raw.status));
for (const field of ['phone', 'pin', 'email', 'token', 'password', 'recovery']) {
  assert(`the profile JSON does not carry "${field}"`, !new RegExp(`"${field}"`, 'i').test(rawText), rawText.slice(0, 200));
}
assert('the profile JSON carries the public name', rawText.includes('بائع الملف العام'), rawText.slice(0, 200));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));

  // a visitor: nothing in localStorage
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate(() => localStorage.clear());
  await p.goto(`${BASE}/#/seller/${sellerId}`, { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 900));

  const body = await p.evaluate(() => document.body.innerText);
  assert('the seller page shows the name to a visitor', body.includes('بائع الملف العام'), body.slice(0, 200));
  assert('the seller page shows the ad they published', body.includes(TITLE), body.slice(0, 300));
  assert('the page renders without a javascript error', errors.length === 0, errors.join(' | '));

  // the number that belongs to the account, not to the shopfront
  assert('the phone number is not on the page', !body.includes(phone), 'the phone number is rendered');
  assert('no token is on the page', !/eyJ[A-Za-z0-9_-]{10,}/.test(body), 'something that looks like a token is rendered');

  const dir = ensureOut();
  await p.screenshot({ path: `${dir}/seller-profile-390.png`, fullPage: false });

  // a stranger controls this id
  const missingId = 99999999;
  // a hash change is not a navigation, so this is set in the page rather than through goto
  await p.evaluate((id) => { window.location.hash = '#/seller/' + id; }, missingId);
  await new Promise((r2) => setTimeout(r2, 900));
  const missingBody = await p.evaluate(() => document.body.innerText);
  assert('an id that does not exist shows an empty state rather than a crash', missingBody.length > 0 && !/undefined|NaN/.test(missingBody), missingBody.slice(0, 200));
  assert('and it does not keep showing the real seller', !missingBody.includes('بائع الملف العام'), missingBody.slice(0, 200));
  assert('and it raises no javascript error', errors.length === 0, errors.join(' | '));
  await p.screenshot({ path: `${dir}/seller-profile-missing-390.png`, fullPage: false });
} finally {
  await browser.close();
}

exitOnFailure(failed);
console.log(`\n${failed === 0 ? 'all checks passed' : failed + ' check(s) failed'}`);
