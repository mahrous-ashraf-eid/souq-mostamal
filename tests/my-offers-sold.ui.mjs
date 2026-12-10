// The seller's «عروضي» page, read off the screen it draws.
//
// The case: an offer is pending on an ad the seller then marks sold directly. The direct sale lands on the cycle
// the offer already minted, so "current cycle" alone would leave accept and counter on a sold ad. What the page
// must show there is the move that closes the negotiation (decline, or withdraw for the buyer) and NOT the two
// that would move a live deal. A second, genuinely live offer is read on the same screen as the control: it must
// keep all three moves, so this test cannot pass by hiding the buttons everywhere.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure, ensureOut, shotPath } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
let seq = 0;
const phone = () => '0158' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => {
  const p = phone();
  const code = (await api('/api/auth/otp/start', { method: 'POST', body: { phone: p } })).d?.demo_code;
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone: p, pin: '482916', code } })).d;
};
const seller = await reg('بائع العروض');
const buyer = await reg('مشتري العروض');
assert('both accounts exist', !!seller?.token && !!buyer?.token);
const cat = (await api('/api/meta')).d.categories.find((c) => !c.rent_allowed).id;
const publish = async (title, price) => (await api('/api/listings', {
  token: seller.token, method: 'POST',
  body: { title, description: 'حالة جيدة', category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price },
})).d;

const SOLD = await publish('غسالة اتوماتيك — اتباعت', 3000);
const LIVE = await publish('بوتاجاز — لسه معروض', 2200);
const soldOffer = (await api(`/api/listings/${SOLD.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 2600 } })).d;
const liveOffer = (await api(`/api/listings/${LIVE.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 2000 } })).d;
const sold = await api(`/api/listings/${SOLD.id}/sold`, { token: seller.token, method: 'POST', body: {} });
assert('the first ad is sold directly while its offer is still pending', sold.status === 200, 'HTTP ' + sold.status);
assert('the second ad keeps its offer live', (await api(`/api/listings/${LIVE.id}`, { token: seller.token })).d?.status === 'active');

const out = ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  // localStorage needs a document from this origin: about:blank refuses it, so land on the site first.
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  // The rows of «عروضي», read as a person sees them: the ad's title and the buttons in that row.
  const rows = async (token) => {
    await p.evaluate((t) => localStorage.setItem('souq_token', t), token);
    await p.goto(BASE + '/?v=' + Date.now() + '#/my/offers', { waitUntil: 'networkidle2' });
    await p.waitForSelector('table.offers-table tbody tr', { timeout: 20000 });
    return p.evaluate(() => [...document.querySelectorAll('table.offers-table tbody tr')].map((tr) => ({
      title: (tr.querySelector('td a b') || {}).textContent || '',
      buttons: [...tr.querySelectorAll('button')].map((b) => b.textContent.trim()),
      text: (tr.textContent || '').slice(0, 120),
    })));
  };

  const sellerRows = await rows(seller.token);
  const soldRow = sellerRows.find((r) => r.title.includes('غسالة'));
  const liveRow = sellerRows.find((r) => r.title.includes('بوتاجاز'));
  assert('the sold ad\'s offer is on the page', !!soldRow, JSON.stringify(sellerRows.map((r) => r.title)));
  assert('on a sold ad the seller sees decline and no accept or counter',
    !!soldRow && soldRow.buttons.includes('رفض') && !soldRow.buttons.includes('قبول') && !soldRow.buttons.includes('فاصل'),
    JSON.stringify(soldRow && soldRow.buttons));
  assert('the live offer keeps all three moves (the control)',
    !!liveRow && ['قبول', 'فاصل', 'رفض'].every((b) => liveRow.buttons.includes(b)),
    JSON.stringify(liveRow && liveRow.buttons));
  await p.screenshot({ path: shotPath('my-offers-seller-390.png'), fullPage: true });

  const buyerRows = await rows(buyer.token);
  const soldBuyerRow = buyerRows.find((r) => r.title.includes('غسالة'));
  const liveBuyerRow = buyerRows.find((r) => r.title.includes('بوتاجاز'));
  assert('the buyer can still withdraw from the sold ad\'s offer',
    !!soldBuyerRow && soldBuyerRow.buttons.some((b) => b.includes('سحب')), JSON.stringify(soldBuyerRow && soldBuyerRow.buttons));
  assert('and the live offer still offers the buyer a withdraw', !!liveBuyerRow && liveBuyerRow.buttons.some((b) => b.includes('سحب')),
    JSON.stringify(liveBuyerRow && liveBuyerRow.buttons));
  await p.screenshot({ path: shotPath('my-offers-buyer-390.png'), fullPage: true });

  // the page is a screen, not a claim: the API behind it says the same two things
  const sellerApi = ((await api('/api/my/offers', { token: seller.token })).d?.offers || [])
    .find((o) => Number(o.id) === Number(soldOffer.id));
  assert('the API agrees with the screen about the sold ad\'s offer',
    !!sellerApi && sellerApi.respondable === true && sellerApi.actionable === false,
    JSON.stringify(sellerApi && { respondable: sellerApi.respondable, actionable: sellerApi.actionable }));
  assert('and about the live one', ((await api('/api/my/offers', { token: seller.token })).d?.offers || [])
    .find((o) => Number(o.id) === Number(liveOffer.id))?.actionable === true);
} finally {
  await browser.close();
  exitOnFailure(failed);
}
