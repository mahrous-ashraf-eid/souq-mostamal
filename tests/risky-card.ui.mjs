// The scam badge on the card that renders listings almost everywhere: the feed, search, price drops, saved
// search results, the similar strip, my listings and favourites.
//
// Read off the rendered card, not the payload. The payload carried `risky: true` for months while the card
// drew title, price, governorate, condition and a sold/rent/donate/featured flag and nothing else, and a test
// that asserted the flag was in the JSON would have passed the whole time.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
let seq = 0;
const phone = () => '0156' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone: p } })).d?.demo_code;
const reg = async (name) => { const p = phone(); return (await api('/api/auth/register', { method: 'POST', body: { name, phone: p, pin: '482916', code: await codeFor(p) } })).d; };
const seller = await reg('صاحب المحل');
const meta = (await api('/api/meta')).d;
const cat = meta.categories.find((c) => !c.rent_allowed).id;
const publish = async (title, description) => (await api('/api/listings', { token: seller.token, method: 'POST', body: { title, description, category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 900 } })).d;

const RISKY = await publish('ثلاجة نوفروست ١٤ قدم', 'ابعت الفلوس قبل الشحن وأنا أحوّلها');
const CLEAN = await publish('مكتبة خشب زان', 'حالة جيدة، استعمال سنة');

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), seller.token);

  // The badge, read off the card the browser drew: the flag's text, and which card it is on.
  const cardFlags = async (hash, title) => {
    await p.goto(BASE + '/' + hash, { waitUntil: 'networkidle2' });
    await p.waitForSelector('a.card', { timeout: 20000 });
    return p.evaluate((t) => {
      const cards = [...document.querySelectorAll('a.card')];
      const card = cards.find((c) => (c.querySelector('.card-title') || {}).textContent?.includes(t));
      if (!card) return { found: false, titles: cards.map((c) => (c.querySelector('.card-title') || {}).textContent).slice(0, 12) };
      return { found: true, flags: [...card.querySelectorAll('.flag')].map((f) => f.textContent.trim()) };
    }, title);
  };

  const feedRisky = await cardFlags('#/', 'ثلاجة نوفروست');
  assert('the feed draws the flagged listing', feedRisky.found, JSON.stringify(feedRisky));
  assert('the card shows the scam badge as visible text', feedRisky.found && feedRisky.flags.includes('⚠️ انتبه'), JSON.stringify(feedRisky.flags));

  const feedClean = await cardFlags('#/', 'مكتبة خشب زان');
  assert('a clean card carries no scam badge', feedClean.found && !feedClean.flags.some((f) => f.includes('انتبه')), JSON.stringify(feedClean.flags));

  // Sold too: the card's other flag must not replace the warning. This is the case an if/else chain loses,
  // and the moment it matters most - a stranger looking at a sold ad still needs to know it was flagged.
  const buyer = await reg('مشتري');
  const fav = await api(`/api/listings/${RISKY.id}/favorite`, { token: buyer.token, method: 'POST', body: {} });
  assert('a stranger can save the flagged listing', fav.d && fav.d.favorite === true, JSON.stringify(fav.d));
  const sold = await api(`/api/listings/${RISKY.id}/sold`, { token: seller.token, method: 'POST', body: {} });
  assert('the flagged listing can be marked sold', sold.status === 200, `${sold.status} ${JSON.stringify(sold.d)}`);
  await p.evaluate((t) => localStorage.setItem('souq_token', t), buyer.token);
  const savedRisky = await cardFlags('#/my/favorites', 'ثلاجة نوفروست');
  assert('a sold flagged listing still shows the scam badge', savedRisky.found && savedRisky.flags.includes('⚠️ انتبه'), JSON.stringify(savedRisky.flags));
  assert('and it still shows its sold flag, so neither hides the other', savedRisky.found && savedRisky.flags.includes('اتباع'), JSON.stringify(savedRisky.flags));
} finally {
  await browser.close();
}
exitOnFailure(failed, 'risky-card.ui.mjs');
