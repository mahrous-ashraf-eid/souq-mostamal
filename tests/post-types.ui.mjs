// P0-6 in the real form: «إيجار» appears only for a category the server accepts it for.
//
// The unit test covers the mapping; this drives the picker, because the bug was a row of buttons
// offering a type the API refuses. It picks a category the server forbids rent for, walks to the
// type step, and checks the word is not there — then does the same for one where it must be.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const tok = (await api('/api/auth/login', { method: 'POST', body: { phone: '01110000001', pin: '1234' } })).d.token;
  const meta = (await api('/api/meta')).d;
  const allowed = meta.categories.find((c) => c.rent_allowed);
  const refused = meta.categories.find((c) => !c.rent_allowed);
  assert('the server marks some categories rentable and others not', !!allowed && !!refused, JSON.stringify({ allowed: allowed && allowed.slug, refused: refused && refused.slug }));

  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), tok);

  const openTypeStep = async (catId) => {
    await p.evaluate(() => { try { localStorage.removeItem('souq_post_draft'); } catch {} });
    // the same hash does not reload, so leave the form first and come back to a fresh step 1
    await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await p.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.cat-chip', { timeout: 20000 });
    const clicked = await p.evaluate((id) => {
      const chips = [...document.querySelectorAll('.cat-chip')];
      const chip = chips[id];
      if (!chip) return false;
      chip.click();
      return true;
    }, meta.categories.findIndex((c) => c.id === catId));
    assert('the category chip for ' + catId + ' is on screen', clicked, String(clicked));
    await p.$eval('button.btn-block', (b) => b.click());
    await p.waitForSelector('input[data-field=title]', { timeout: 10000 });
    return p.evaluate(() => document.body.innerText);
  };

  const refusedText = await openTypeStep(refused.id);
  assert('a category the server refuses rent for shows no «إيجار»', !refusedText.includes('إيجار'), refusedText.slice(0, 200));
  assert('it still offers «بيع» and the symbolic price', refusedText.includes('بيع') && refusedText.includes('بسعر رمزي'), refusedText.slice(0, 200));

  const allowedText = await openTypeStep(allowed.id);
  assert('a category the server allows rent for does show «إيجار»', allowedText.includes('إيجار'), allowedText.slice(0, 200));
} catch (e) {
  assert('the type-step check ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
