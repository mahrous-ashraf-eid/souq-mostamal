// The counter-offer buttons, read off the screen that draws them.
//
// The defect this file pins: `offers` recorded the two parties but never the direction of the proposal, so
// the old code assumed the seller is always the one deciding. A seller's counter was written as a `pending`
// row the seller alone could answer, and the buyer - the person it was addressed to - had no accept path at
// all. `Chat.jsx` drew the buyer an "agree to X" button anyway, keyed off `o.note === 'عرض مضاد من البائع'`,
// and pressing it returned 403: the app offered a button that could not work.
//
// The same string decided who saw the seller's buttons, and `POST /api/listings/:id/offers` stores the note
// from the request body, so a buyer who typed the seller's wording took the seller's accept/decline/counter
// away and gained a button that 403'd. A string a stranger types decided which buttons rendered.
//
// So the four things asserted here are about what a person can do, not about the JSON:
//   1. the buyer sees an accept path on the seller's counter, and it reaches the server (200, accepted)
//   2. the seller's card for a genuine buyer offer still has all three moves - the honest case the forged
//      note was breaking, asserted on its own rather than as a side effect
//   3. the same row on the buyer's offers page (a different component) carries the same two buttons
//   4. the status renders as a label, not as the raw `counter_pending`, and the withdraw button - the one
//      action that gives up an offer the buyer never made - is absent
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, check, exitOnFailure, ensureOut, shotPath } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
let seq = 0;
const phone = () => '0157' + String(Date.now() + (seq++)).slice(-7);
const codeFor = async (p) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone: p } })).d?.demo_code;
const reg = async (name) => {
  const p = phone();
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone: p, pin: '482916', code: await codeFor(p) } })).d;
};

const seller = await reg('بائع العدادات');
const buyer = await reg('مشتري العدادات');
const meta = (await api('/api/meta')).d;
const cat = meta.categories.find((c) => !c.rent_allowed).id;
const publish = async (title) => (await api('/api/listings', {
  token: seller.token, method: 'POST',
  body: { title, description: 'حالة جيدة', category_id: cat, condition: 'جيد', governorate: 'القاهرة', listing_type: 'sale', price: 900 },
})).d;

const HONEST = await publish('تليفون نضيف للبيع');
const COUNTER = await publish('لاب توب للبيع');

// The honest buyer offer, no note at all.
const honestOffer = (await api(`/api/listings/${HONEST.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 700 } })).d;
// The same offer with the seller's counter wording typed into the note by the buyer: the forged case.
const forgedOffer = (await api(`/api/listings/${COUNTER.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 700, note: 'عرض مضاد من البائع' } })).d;

const honestConv = (await api(`/api/listings/${HONEST.id}/chat`, { token: buyer.token, method: 'POST', body: {} })).d?.conversation_id;
const counterConv = (await api(`/api/listings/${COUNTER.id}/chat`, { token: buyer.token, method: 'POST', body: {} })).d?.conversation_id;


const out = ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const posts = [];
  p.on('request', (r) => { if (r.method() === 'POST') posts.push({ url: r.url().replace(BASE, ''), body: r.postData() }); });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });

  // Read the offer cards the chat drew: their title, their status line and the buttons inside them.
  const cards = async (hash, token) => {
    // A cache-busting query, because a hash-only change does not reload the page: switching accounts
    // between reads kept the previous user's object in memory while the token was already the new one, and
    // the cards were then drawn for the wrong person. That is a bug in the test, not in the app - the app
    // is right to keep its user until a reload.
    await p.evaluate((t) => localStorage.setItem('souq_token', t), token);
    await p.goto(BASE + '/?v=' + Date.now() + '#' + hash, { waitUntil: 'networkidle2' });
    await p.waitForSelector('.offer-card', { timeout: 20000 });
    return p.evaluate(() => [...document.querySelectorAll('.offer-card')].map((c) => ({
      title: (c.querySelector('div') || {}).textContent || '',
      amount: (c.querySelector('.amt') || {}).textContent || '',
      status: (c.querySelector('.offer-status') || {}).textContent || '',
      buttons: [...c.querySelectorAll('button')].map((b) => b.textContent.trim()),
    })));
  };

  // 2. The seller's card for a genuine buyer offer: all three moves, on its own.
  const sellerHonest = await cards(`/chat/${honestConv}`, seller.token);
  const card = sellerHonest.find((c) => c.amount.includes('700')) || sellerHonest[0];
  assert('the seller sees accept, counter and decline on a genuine buyer offer',
    card && ['قبول', 'فاصل', 'رفض'].every((label) => card.buttons.includes(label)),
    JSON.stringify(card));

  // The forged note, read before the seller answers that row: the seller keeps the same three moves and
  // never gains the buyer's agree button. Reading it after the counter would read a row the seller had
  // already answered, which is a different state and would have hidden this.
  // The forged note: the seller keeps the same three moves, and never gains the buyer's agree button.
  const sellerForged = await cards(`/chat/${counterConv}`, seller.token);
  const fcard = sellerForged.find((c) => c.amount.includes('700')) || sellerForged[0];
  assert('a buyer typing the counter wording does not take the seller buttons away',
    fcard && ['قبول', 'فاصل', 'رفض'].every((label) => fcard.buttons.includes(label)),
    JSON.stringify(fcard));
  assert('a buyer typing the counter wording does not gain an agree button',
    fcard && !fcard.buttons.some((b) => b.includes('وافق')),
    JSON.stringify(fcard && fcard.buttons));

  // The seller answers the forged-note offer. From here the row is the seller's counter, which is the row
  // the buyer must be able to answer.
  const countered = await api(`/api/offers/${forgedOffer.id}/respond`, { token: seller.token, method: 'POST', body: { action: 'counter', counter_amount: 800 } });

  // 1. The buyer's card on the seller's counter: an accept path, no withdraw.
  const buyerCards = await cards(`/chat/${counterConv}`, buyer.token);
  const bcard = buyerCards.find((c) => c.amount.includes('800')) || buyerCards[0];
  assert('the buyer sees an accept button on the seller counter',
    bcard && bcard.buttons.some((b) => b.includes('وافق على')),
    JSON.stringify(bcard));
  assert('the buyer cannot withdraw a counter they did not propose',
    bcard && !bcard.buttons.includes('اسحب العرض'),
    JSON.stringify(bcard && bcard.buttons));
  await p.screenshot({ path: shotPath('counter-buyer-chat-390.png'), fullPage: false });

  // 3 and 4. The same row on the buyer's offers page, which is a different component.
  await p.evaluate((t) => localStorage.setItem('souq_token', t), buyer.token);
  await p.goto(BASE + '/?v=' + Date.now() + '#/my/offers', { waitUntil: 'networkidle2' });
  await p.waitForSelector('.offers-table', { timeout: 20000 });
  const myRow = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('.offers-table tbody tr')];
    const row = rows.find((r) => r.textContent.includes('800')) || rows[0];
    if (!row) return null;
    return {
      text: row.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
      status: (row.querySelector('.offer-status') || {}).textContent || '',
      buttons: [...row.querySelectorAll('button')].map((b) => b.textContent.trim()),
    };
  });
  assert('the buyer offers page shows the accept button on the seller counter',
    myRow && myRow.buttons.some((b) => b.includes('وافق على')),
    JSON.stringify(myRow));
  assert('the buyer offers page shows no withdraw button on the seller counter',
    myRow && !myRow.buttons.includes('اسحب العرض'),
    JSON.stringify(myRow && myRow.buttons));
  assert('the status renders as a label, not as the raw counter_pending',
    myRow && myRow.status.includes('عرض مضاد') && !myRow.status.includes('counter_pending'),
    JSON.stringify(myRow && myRow.status));
  await p.screenshot({ path: shotPath('counter-buyer-my-offers-390.png'), fullPage: false });

  // The button must reach the route that accepts the counter, and the row must end accepted.
  posts.length = 0;
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('.offers-table tbody tr')];
    const row = rows.find((r) => r.textContent.includes('800')) || rows[0];
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent.includes('وافق على'));
    btn.click();
  });
  await new Promise((r) => setTimeout(r, 1200));
  const respondPost = posts.find((x) => /\/api\/offers\/\d+\/respond$/.test(x.url));
  assert('pressing agree posts to the offer respond route',
    !!respondPost, JSON.stringify(posts.map((x) => x.url)));
  assert('the posted action is accept',
    respondPost && String(respondPost.body).includes('accept'), JSON.stringify(respondPost));
  const after = await api(`/api/offers/${countered.d?.new_offer_id}`, { token: buyer.token });
  const list = (await api('/api/my/offers', { token: buyer.token })).d?.offers || [];
  const row = list.find((o) => o.id === countered.d?.new_offer_id);
  assert('the counter ends accepted after the buyer presses agree',
    row && row.status === 'accepted',
    JSON.stringify({ id: countered.d?.new_offer_id, row, after: after.d }));

  // 5. A pending offer whose ad was sold directly: the card keeps the move that closes the negotiation
  // (decline) and loses the two that would move a live deal (accept, counter). The ad is SOLD, and the cycle
  // alone said "current" because the direct sale landed on the cycle the offer minted.
  const SOLD = await publish('مكواة بخار للبيع');
  const soldOffer = (await api(`/api/listings/${SOLD.id}/offers`, { token: buyer.token, method: 'POST', body: { amount: 650 } })).d;
  const soldConv = (await api(`/api/listings/${SOLD.id}/chat`, { token: buyer.token, method: 'POST', body: {} })).d?.conversation_id;
  const offCycle = ((await api('/api/my/offers', { token: buyer.token })).d?.offers || [])
    .find((o) => Number(o.id) === Number(soldOffer.id))?.sale_cycle;
  const soldRes = await api(`/api/listings/${SOLD.id}/sold`, { token: seller.token, method: 'POST', body: {} });
  assert('the direct sale lands on the cycle the offer already minted',
    soldRes.status === 200 && offCycle !== null && offCycle !== undefined && Number(soldRes.d.cycle) === Number(offCycle),
    `${soldRes.status} ${JSON.stringify(soldRes.d)} offer cycle ${offCycle}`);
  const soldCards = await cards(`/chat/${soldConv}`, seller.token);
  const scard = soldCards.find((c) => c.amount.includes('650')) || soldCards[0];
  assert('on a sold ad the seller keeps decline and loses accept and counter',
    scard && scard.buttons.includes('رفض') && !scard.buttons.includes('قبول') && !scard.buttons.includes('فاصل'),
    JSON.stringify(scard && scard.buttons));
} finally {
  await browser.close();
  exitOnFailure(failed);
}
