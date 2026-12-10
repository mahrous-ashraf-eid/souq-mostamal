// The two surfaces that show a listing to someone who never opened it: the comparison table and the chat
// header. Both received `risky` from the server (listingCard at index.js:287) and both drew the title,
// the price and nothing else, so the warning existed on the page nobody had reached yet.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
let seq = 0;
const phone = () => '0157' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone: p } })).d?.demo_code;
const reg = async (name) => { const p = phone(); return (await api('/api/auth/register', { method: 'POST', body: { name, phone: p, pin: '482916', code: await codeFor(p) } })).d; };
const seller = await reg('بائع٢'), buyer = await reg('مشتري٢');
const meta = (await api('/api/meta')).d;
const cat = meta.categories.find((c) => !c.rent_allowed).id;
const publish = async (title, description) => (await api('/api/listings', { token: seller.token, method: 'POST', body: { title, description, category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 1200 } })).d;
const RISKY = await publish('بوتاجاز ٥ شعلة', 'ابعت الفلوس قبل الشحن وأنا أحوّلها');
const CLEAN = await publish('سخان غاز ١٠ لتر', 'استعمال خفيف، شغال تمام');
const conv = await api(`/api/listings/${RISKY.id}/chat`, { token: buyer.token, method: 'POST', body: {} });
const convId = conv.d?.conversation_id || conv.d?.id;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t, a, b) => { localStorage.setItem('souq_token', t); localStorage.setItem('souq_compare', JSON.stringify([a, b])); }, buyer.token, RISKY.id, CLEAN.id);

  // Compare: read the column the browser drew under each title.
  await p.goto(`${BASE}/#/compare?ids=${RISKY.id},${CLEAN.id}`, { waitUntil: 'networkidle2' });
  await p.waitForSelector('table.cmp-table', { timeout: 20000 });
  const cols = await p.evaluate(() => {
    const head = document.querySelector('table.cmp-table tr');
    return [...head.querySelectorAll('td')].map((td) => ({
      href: (td.querySelector('a[href^="#/listing/"]') || {}).getAttribute?.('href') || '',
      text: td.innerText.replace(/\s+/g, ' ').trim(),
    }));
  });
  const byHref = (id) => cols.find((c) => c.href === '#/listing/' + id);
  const cRisky = byHref(RISKY.id), cClean = byHref(CLEAN.id);
  assert('compare drew both listings', !!cRisky && !!cClean, JSON.stringify(cols));
  assert('the flagged column carries the scam badge as visible text', !!cRisky && cRisky.text.includes('⚠️ انتبه'), JSON.stringify(cRisky && cRisky.text));
  assert('the clean column does not', !!cClean && !cClean.text.includes('انتبه'), JSON.stringify(cClean && cClean.text));

  // Chat header: the listing under discussion, named to a buyer who has only seen the title in a list.
  assert('the buyer has a conversation about the flagged listing', !!convId, JSON.stringify(conv.d));
  await p.goto(`${BASE}/#/chat/${convId}`, { waitUntil: 'networkidle2' });
  await p.waitForSelector('.chat-head', { timeout: 20000 });
  const head = await p.evaluate(() => (document.querySelector('.chat-head') || {}).innerText.replace(/\s+/g, ' ').trim());
  assert('the chat header names the flagged listing', head.includes('بوتاجاز'), JSON.stringify(head));
  // Not `innerText.includes`: that string is present even when the one-line ellipsis has clipped it, which
  // is exactly what happened on the first attempt. The badge has to be a box inside the header's box.
  const geo = await p.evaluate(() => {
    const head = document.querySelector('.chat-head');
    if (!head) return { found: false };
    const badge = [...head.querySelectorAll('*')].find((el) => !el.children.length && el.textContent.trim() === '⚠️ انتبه');
    if (!badge) return { found: false };
    const b = badge.getBoundingClientRect(), h = head.getBoundingClientRect();
    return {
      found: true,
      inside: b.width > 0 && b.height > 0 && b.left >= h.left - 1 && b.right <= h.right + 1 && b.top >= h.top - 1 && b.bottom <= h.bottom + 1,
      rect: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)],
      head: [Math.round(h.left), Math.round(h.top), Math.round(h.width), Math.round(h.height)],
      viewport: window.innerWidth,
    };
  });
  assert('the chat header carries the scam badge', geo.found, JSON.stringify(geo));
  assert('and the badge is drawn inside the header box, not clipped by the ellipsis', geo.found && geo.inside && geo.rect[0] + geo.rect[2] <= geo.viewport, JSON.stringify(geo));
} finally {
  await browser.close();
}
exitOnFailure(failed, 'risky-compare-chat.ui.mjs');
