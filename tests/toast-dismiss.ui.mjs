// The toast is the only feedback the seller gets after «اتباع», and it floats over the bottom of the page.
// QA's report: it sat over the dashboard's tab row and could not be got rid of, so the reader looked at the
// page through it for 3.2 seconds. The fix is a visible ✕ inside the pill. A ✕ that does not dismiss is the
// same defect as a check that cannot fail, so these assertions press it and read what happened.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
const phone = '015' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const code = (await api('/api/auth/otp/start', { method: 'POST', body: { phone } })).d?.demo_code;
const seller = (await api('/api/auth/register', { method: 'POST', body: { name: 'صاحب المحل', phone, pin: '482916', code } })).d;
const meta = (await api('/api/meta')).d;
const cat = meta.categories.find((c) => !c.rent_allowed).id;
await api('/api/listings', { token: seller.token, method: 'POST', body: { title: 'مكتبة خشب مستعملة', category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 390 } });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), seller.token);
  await p.goto(BASE + '/#/my', { waitUntil: 'networkidle2' });
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => (x.textContent || '').trim().includes('اتباع')), { timeout: 20000 });
  await p.evaluate(() => { [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim().includes('اتباع')).click(); });
  await p.waitForFunction(() => { const e = document.getElementById('souq-toast'); return e && e.className === 'toast'; }, { timeout: 10000 });

  const shown = await p.evaluate(() => {
    const e = document.getElementById('souq-toast');
    const x = e.querySelector('.toast-x');
    return {
      text: e.textContent,
      pill: getComputedStyle(e).pointerEvents,
      hasX: !!x,
      xText: x ? x.textContent.trim() : null,
      xPointer: x ? getComputedStyle(x).pointerEvents : null,
      xBox: x ? x.getBoundingClientRect().toJSON() : null,
    };
  });
  assert('the toast after «اتباع» carries the message', shown.text.includes('اتباع'), JSON.stringify(shown.text));
  assert('the pill does not swallow a tap meant for the card under it', shown.pill === 'none', shown.pill);
  assert('it offers a visible control to dismiss it', shown.hasX && shown.xText === '✕', JSON.stringify(shown.xText));
  assert('that control is a real tap target, not decoration', shown.xPointer === 'auto' && shown.xBox.width > 8 && shown.xBox.height > 8, JSON.stringify(shown.xBox));

  await p.click('#souq-toast .toast-x');
  await new Promise((r) => setTimeout(r, 250));
  const after = await p.evaluate(() => { const e = document.getElementById('souq-toast'); return { cls: e.className, text: e.textContent }; });
  assert('pressing it clears the toast at once, before the 3.2s timer', after.cls === '' && after.text === '', JSON.stringify(after));
  await new Promise((r) => setTimeout(r, 900));
  const later = await p.evaluate(() => { const e = document.getElementById('souq-toast'); return { cls: e.className, text: e.textContent }; });
  assert('and it does not come back while the page stays open', later.cls === '' && later.text === '', JSON.stringify(later));
} finally {
  await browser.close();
}
exitOnFailure(failed, 'toast-dismiss.ui.mjs');
