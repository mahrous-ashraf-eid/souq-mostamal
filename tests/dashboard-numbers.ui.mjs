// The three numbers a seller reads on the dashboard, read off the rendered page.
//
// Why a UI test and not a query: `sold_avg`, `rental_total` and `sold_count` reach a screen and nothing
// anywhere asserted their value. Two of the three changed formula today. A test against the API proves the
// payload; the defect this morning was a number that was right in the payload and misleading on the page.
// So every assertion below reads text the browser drew.
//
// Three states, because they are the three a seller can be in:
//   A. no sales at all            -> total 0, no unknown tile, average '—'
//   B. one sale with no price     -> total 0 AND the unknown tile says 1 (the morning's defect)
//   C. one priced sale            -> total is the price, average is the price, the unknown tile from B stays
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
const codeFor = async (phone) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone } })).d?.demo_code;
const reg = async (name) => {
  const phone = '013' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const code = await codeFor(phone);
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone, pin: '482916', code } })).d;
};

const seller = await reg('صاحب المحل');
const buyer = await reg('مشتري المحل');
const meta = (await api('/api/meta')).d;
const cat = meta.categories.find((c) => !c.rent_allowed).id;
const listing = async (price, title) => (await api('/api/listings', { token: seller.token, method: 'POST', body: { title, category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price } })).d;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), seller.token);
  // The revenue panel's tiles, as the browser drew them: label -> value, plus what the unknown tile says
  // out loud and whether it is drawn differently from the plain ones.
  //
  // #/my opens on «إعلاناتي»; the revenue tiles are behind the «إحصائياتي 📊» tab, so pressing it is part of
  // reading the screen rather than setup. Without that press every `.stat` query below finds nothing and
  // the whole file times out.
  const tiles = async () => {
    await p.goto(BASE + '/#/my', { waitUntil: 'networkidle2' });
    await p.waitForSelector('.tabs button', { timeout: 20000 });
    // The page mounts the tabs before the profile request and the analytics request have both landed, and a
    // tab pressed in that window is lost when the component re-renders with the user row. Measured: pressing
    // the tab the instant `.tabs button` exists leaves the default tab on screen and no `.stat` ever appears.
    await new Promise((r) => setTimeout(r, 1200));
    await p.evaluate(() => {
      const b = [...document.querySelectorAll('.tabs button')].find((x) => x.textContent.trim() === 'إحصائياتي 📊');
      if (!b) throw new Error('the analytics tab is not on the dashboard');
      b.click();
    });
    await p.waitForFunction(() => [...document.querySelectorAll('.stat .k')].length > 0, { timeout: 20000 });
    return p.evaluate(() => {
      const out = {};
      let unknownNote = null, unknownWarn = false, unknownTitle = null;
      for (const s of document.querySelectorAll('.stat')) {
        const k = s.querySelector('.k'), v = s.querySelector('.v');
        if (!k || !v) continue;
        out[k.textContent.trim()] = v.textContent.trim();
        if (k.textContent.trim() === 'غير مسجّل') {
          const n = s.querySelector('.stat-note');
          unknownNote = n ? n.textContent.trim() : null;
          unknownWarn = s.classList.contains('stat-warn');
          unknownTitle = s.getAttribute('title');
        }
      }
      return { tiles: out, unknownNote, unknownWarn, unknownTitle, warnCount: document.querySelectorAll('.stat.stat-warn').length };
    });
  };

  // ---- A. no sales ------------------------------------------------------------------------------
  const a = await tiles();
  const unknownA = a.tiles['غير مسجّل'];
  assert('A: a seller with no sales has no unknown tile', unknownA === undefined, JSON.stringify(a.tiles));
  const soldTotalA = Object.entries(a.tiles).find(([k]) => k.includes('مبيوع') || k.includes('إجمالي'));
  assert('A: and the sold total reads 0', !!soldTotalA && soldTotalA[1] === '0', JSON.stringify(a.tiles));
  assert('A: with no unrecorded sale there is no warning card on the screen', a.warnCount === 0, String(a.warnCount));

  // ---- B. one sale with no recorded price -------------------------------------------------------
  const l1 = await listing(4200, 'كرسي مكتب — بيع بلا سعر');
  const sold = await api(`/api/listings/${l1.id}/sold`, { token: seller.token, method: 'POST', body: {} });
  assert('B: the seller can mark the listing sold', sold.status === 200 || sold.status === 201, `${sold.status} ${JSON.stringify(sold.d)}`);
  const b = await tiles();
  assert('B: the unknown tile appears and says 1', b.tiles['غير مسجّل'] === '1', JSON.stringify(b.tiles));
  // The morning's defect was not a missing number, it was an explanation that only existed in `title=`.
  // So these read the sentence off the card, and read the drawn treatment off the card's own classes.
  assert('B: the tile says in visible text that the sale is not in the total', b.unknownNote === 'مش داخل في الإجمالي', JSON.stringify(b.unknownNote));
  assert('B: the explanation is not only a tooltip', b.unknownTitle === null, JSON.stringify(b.unknownTitle));
  assert('B: the tile is drawn as a warning, not like the plain cards', b.unknownWarn === true && b.warnCount === 1, `warn=${b.unknownWarn} count=${b.warnCount}`);
  const soldTotalB = Object.values(b.tiles)[Object.keys(b.tiles).findIndex((k) => k.includes('مبيوع') || k.includes('إجمالي'))];
  assert('B: and the total does not absorb the asking price', soldTotalB === '0', JSON.stringify(b.tiles));

  // ---- C. one priced sale -----------------------------------------------------------------------
  const l2 = await listing(3500, 'طاولة خشب — بيع بسعر');
  const offer = await api(`/api/listings/${l2.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 3500 } });
  // The seller's answer goes through /respond with an action, not a verb on the path: there is no
  // /api/offers/:id/accept route, and asking for one is a 404 that reads like a broken sale path.
  const accepted = await api(`/api/offers/${offer.d.id}/respond`, { token: seller.token, method: 'POST', body: { action: 'accept' } });
  const confirmed = await api(`/api/offers/${offer.d.id}/confirm`, { token: buyer.token, method: 'POST', body: {} });
  assert('C: the sale path completes through offer, accept and confirm', accepted.status < 300 && confirmed.status < 300, `${accepted.status}/${confirmed.status}`);
  const c = await tiles();
  const totalC = c.tiles[Object.keys(c.tiles).find((k) => k.includes('مبيوع') || k.includes('إجمالي'))];
  assert('C: the sold total shows the agreed price, not 0 and not the asking price of the unsold one', totalC && totalC !== '0' && totalC !== '4200', JSON.stringify(c.tiles));
  const avgC = c.tiles[Object.keys(c.tiles).find((k) => k.includes('متوسط'))];
  assert('C: the average is the one priced sale, not divided by the unpriced one too', avgC && avgC !== '—' && avgC === totalC, JSON.stringify({ totalC, avgC }));
  assert('C: the unknown sale from B is still reported', c.tiles['غير مسجّل'] === '1', JSON.stringify(c.tiles));

  // ---- D. every ad deleted, and the money does not go with them ---------------------------------
  // The stats gate used to be `listings.length === 0` on a query with no status filter, so a seller whose
  // ads were all removed - while their sale and rent rows stayed - was told «انشر إعلان الأول» and shown
  // none of their own revenue. This state is the one that looked fine on screen and was wrong.
  const del1 = await api(`/api/listings/${l1.id}`, { token: seller.token, method: 'DELETE' });
  const del2 = await api(`/api/listings/${l2.id}`, { token: seller.token, method: 'DELETE' });
  assert('D: the seller can delete both ads', del1.status < 300 && del2.status < 300, `${del1.status}/${del2.status}`);
  const dd = await tiles();
  assert('D: with every ad deleted the revenue panel is still on the screen', Object.keys(dd.tiles).length > 0, JSON.stringify(dd.tiles));
  const totalD = dd.tiles[Object.keys(dd.tiles).find((k) => k.includes('مبيوع') || k.includes('إجمالي'))];
  assert('D: and the agreed price from a deleted ad is still counted', !!totalD && totalD !== '0', JSON.stringify({ totalD }));
  assert('D: and the unrecorded sale is still reported', dd.tiles['غير مسجّل'] === '1', JSON.stringify(dd.tiles));
  const emptyMsg = await p.evaluate(() => document.body.innerText.includes('انشر إعلان الأول'));
  assert('D: and the screen still says what to do next', emptyMsg, String(emptyMsg));
} finally {
  await browser.close();
}
exitOnFailure(failed, 'dashboard-numbers.ui.mjs');
