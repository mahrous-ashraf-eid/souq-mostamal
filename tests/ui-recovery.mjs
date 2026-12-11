// The recovery path the app promises a person who loses their PIN or their phone, driven through the
// real screens at 390:
//   register with a 6-digit PIN -> the one-time recovery code is shown -> the session opens ->
//   forgot the PIN with an SMS code -> forgot the PIN with the recovery code -> change the PIN from
//   the Security panel in My.
//
// It creates its own account (phone derived from the clock) and reads the demo code out of the
// screen, so it needs no fixture data and no button that only exists on a hand-made database.
// Any failed step exits 1; the screenshots in OUT are the evidence.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, shotPath, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const p = await browser.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
await p.setViewport({ width: 390, height: 844 });

let failed = 0;
const assert = (name, ok, detail) => { if (!check(name, ok, detail)) failed++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const clickText = async (txt) => {
  const h = await p.evaluateHandle((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.includes(t) && !b.disabled), txt);
  const el = h.asElement();
  if (!el) throw new Error('no enabled button containing: ' + txt);
  await el.evaluate((b) => { b.scrollIntoView({ block: 'center' }); b.click(); });
};
const fill = async (index, value) => {
  const els = await p.$$('.form-card input');
  const el = els[index];
  if (!el) throw new Error(`no input #${index} on the form (found ${els.length})`);
  await el.click({ clickCount: 3 });
  await el.type(value);
};
// A signed-in browser is bounced away from #/login, so the token is cleared on the real origin and
// the page is reloaded before the login screen is used.
const openLogin = async () => {
  await p.goto('about:blank');
  await p.goto(BASE + '/#/login', { waitUntil: 'domcontentloaded' });
  await sleep(300);
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.form-card', { timeout: 15000 });
  await sleep(300);
  // The demo build opens on the demo-accounts tab; every flow here starts on the plain login tab.
  const tab = await p.evaluateHandle(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'دخول' && !b.disabled));
  if (tab.asElement()) { await tab.asElement().evaluate((b) => b.click()); await sleep(250); }
};
// The demo build prints the code it would have sent; the suite runs with SOUQ_DEMO_CODES=1.
const readDemoCode = async (selector, digits) => {
  await p.waitForSelector(selector, { timeout: 15000 });
  const text = await p.$eval(selector, (e) => e.textContent);
  const m = text.match(new RegExp(`(\\d{${digits}})`));
  if (!m) throw new Error(`no ${digits}-digit code on screen: ${text.slice(0, 80)}`);
  return m[1];
};
const apiLogin = async (phone, pin) => {
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }) });
  const d = await r.json().catch(() => ({}));
  return { ok: !!d.token, status: r.status };
};

const phone = '0155' + String(Date.now()).slice(-7);
const pin1 = '482916', pin2 = '735192', pin3 = '846213', pin4 = '359471';
let rc = '';

// 1. register: name, phone, PIN -> SMS code -> the recovery code is shown once
try {
  await openLogin();
  await clickText('حساب جديد');
  await fill(0, 'تجربة استرجاع');
  await fill(1, phone);
  await fill(2, pin1);
  await clickText('ابعت كود التحقق');
  await p.waitForSelector('input[placeholder="0000"]', { timeout: 10000 });
  // The hint that belongs to the code field, not the first hint on the form (which explains OTPs).
  const hint = await p.evaluate(() => document.querySelector('input[placeholder="0000"]')?.closest('.field')?.querySelector('.hint')?.textContent || '');
  const code = (hint.match(/(\d{4})/) || [])[1];
  if (!code) throw new Error('no 4-digit code next to the code field: ' + hint.slice(0, 80));
  await p.type('input[placeholder="0000"]', code);
  await clickText('اعمل الحساب');
  await p.waitForSelector('.recovery-code', { timeout: 15000 });
  rc = (await p.$eval('.recovery-code', (e) => e.textContent)).trim();
  assert('registering shows a recovery code in XXXX-XXXX-XXXX shape', /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(rc), rc);
  await p.screenshot({ path: shotPath('flow-recovery-code-390.png') });
  await clickText('حفظته');
  await sleep(800);
  assert('the account opens right after the recovery code', await p.evaluate(() => !!localStorage.getItem('souq_token')));
} catch (e) { assert('registering shows a recovery code in XXXX-XXXX-XXXX shape', false, e.message); }

// 2. forgot the PIN, with the SMS code, and log in with the new one
try {
  await openLogin();
  await clickText('نسيت');
  await fill(0, phone);
  await clickText('ابعتلي كود');
  const code = await readDemoCode('p.hint b', 6);
  await fill(1, code);
  await fill(2, pin2);
  await p.screenshot({ path: shotPath('flow-forgot-390.png') });
  await clickText('غيّر الرقم السري');
  await sleep(900);
  const r = await apiLogin(phone, pin2);
  assert('forgot-PIN by SMS sets the new PIN', r.ok, `login with the new PIN -> HTTP ${r.status}`);
  const old = await apiLogin(phone, pin1);
  assert('the old PIN stops working', !old.ok, `login with the old PIN still -> HTTP ${old.status}`);
} catch (e) { assert('forgot-PIN by SMS sets the new PIN', false, e.message); }

// 3. log in through the form with the new PIN
try {
  await openLogin();
  await fill(0, phone);
  await fill(1, pin2);
  await p.evaluate(() => document.querySelector('.form-card .btn-primary').click());
  await sleep(1000);
  assert('the login form accepts the new PIN', await p.evaluate(() => !!localStorage.getItem('souq_token')));
} catch (e) { assert('the login form accepts the new PIN', false, e.message); }

// 4. forgot the PIN with the recovery code: the old code is spent and a new one is shown
try {
  await openLogin();
  await clickText('نسيت');
  await clickText('كود الاسترجاع');
  await fill(0, phone);
  await fill(1, rc);
  await fill(2, pin3);
  await clickText('غيّر الرقم السري');
  await p.waitForSelector('.recovery-code', { timeout: 15000 });
  const rc2 = (await p.$eval('.recovery-code', (e) => e.textContent)).trim();
  assert('the recovery code resets the PIN', (await apiLogin(phone, pin3)).ok);
  assert('the new recovery code replaces the old one', rc2 !== rc && /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(rc2), `${rc} -> ${rc2}`);
} catch (e) { assert('the recovery code resets the PIN', false, e.message); }

// 5. change the PIN from the Security panel in My, and confirm the old one is dead
try {
  await openLogin();
  await fill(0, phone);
  await fill(1, pin3);
  await p.evaluate(() => document.querySelector('.form-card .btn-primary').click());
  await sleep(1000);
  await p.goto(BASE + '/#/my', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('button', { timeout: 15000 });
  await sleep(600);
  await clickText('الأمان');
  await p.waitForSelector('.panel input[type="password"]', { timeout: 10000 });
  const pins = await p.$$('.panel input[type="password"]');
  await pins[0].type(pin3);
  await pins[1].type(pin4);
  await clickText('غيّر الرقم السري');
  await sleep(900);
  assert('My page changes the PIN', (await apiLogin(phone, pin4)).ok);
  assert('the PIN it replaced no longer works', !(await apiLogin(phone, pin3)).ok);
  await p.screenshot({ path: shotPath('flow-my-security-390.png') });
} catch (e) { assert('My page changes the PIN', false, e.message); }

assert('no uncaught page errors during the flow', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
await browser.close();
exitOnFailure(failed);
