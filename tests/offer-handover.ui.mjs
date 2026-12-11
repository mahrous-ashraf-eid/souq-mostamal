// Offer → accept → handover → rating, end to end, plus the states that decide whether a market looks
// serious: two offers accepted on the same ad (including two accepts fired at the same moment), what
// happens to the other offers, an offer on an ad that is already finished, confirming twice, and rating
// before any deal exists.
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };
const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};
const codeFor = async (phone) => (await api('/api/auth/otp/start', { method: 'POST', body: { phone } })).d?.demo_code;
const reg = async (name, prefix) => {
  const phone = prefix + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const code = await codeFor(phone);
  return (await api('/api/auth/register', { method: 'POST', body: { name, phone, pin: '482916', code } })).d;
};
const seller = await reg('بائع العرض', '016');
const buyerA = await reg('مشتري أول', '017');
const buyerB = await reg('مشتري تاني', '018');
const buyerC = await reg('مشتري تالت', '019');
assert('four accounts exist for the deal', [seller, buyerA, buyerB, buyerC].every((u) => !!u?.token), 'missing token');

const meta = (await api('/api/meta')).d;
const cat = (meta.categories || []).find((c) => !c.parent_id) || (meta.categories || [])[0];
const mk = async (title, price = 1000) => (await api('/api/listings', { token: seller.token, method: 'POST', body: { title, price, category_id: cat.id, condition: 'جيد', governorate: 'القاهرة', description: 'إعلان لرحلة العرض' } })).d;
const L = await mk('موبايل — رحلة العرض');
assert('the seller published the ad the offers are about', !!L.id, 'no id');

const dir = ensureOut();
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
  const clearToast = () => p.evaluate(() => { const e = document.getElementById('souq-toast'); if (e) { e.textContent = ''; e.className = ''; } });
  const waitToast = async (ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await p.evaluate(() => { const e = document.getElementById('souq-toast'); return e ? e.textContent : ''; }); if (s) return s; await new Promise((r) => setTimeout(r, 100)); } return ''; };
  const as = async (token) => { await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await p.evaluate((t) => localStorage.setItem('souq_token', t), token); };
  const clickText = (txt, sel = 'button') => p.evaluate((t, s) => {
    const b = [...document.querySelectorAll(s)].find((x) => (x.textContent || '').includes(t));
    if (!b) return false; b.click(); return true;
  }, txt, sel);

  // 1. the buyer makes an offer from the ad page
  await as(buyerA.token);
  await p.goto(BASE + '/#/listing/' + L.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  const onAd = await p.evaluate(() => [...document.querySelectorAll('h2')].map((x) => x.textContent).join(' | '));
  assert('the buyer is on the ad before offering', onAd.includes('موبايل'), onAd.slice(0, 80));
  assert('the ad offers a way to make an offer', await clickText('قدّم عرض'), 'no offer button');
  await p.waitForSelector('.modal input[type=number]', { timeout: 8000 });
  await p.type('.modal input[type=number]', '900');
  await clearToast();
  await p.evaluate(() => { const b = [...document.querySelectorAll('.modal button')].find((x) => (x.textContent || '').includes('ابعت')); if (b) b.click(); });
  const offerToast = await waitToast();
  assert('the offer is confirmed on screen', offerToast.length > 0 && !offerToast.includes('حصل خطأ'), offerToast);
  const offersA = (await api('/api/my/offers', { token: buyerA.token })).d.offers || [];
  const myOffer = offersA.find((o) => o.listing_id === L.id);
  assert('the offer is stored as pending', myOffer?.status === 'pending', JSON.stringify(myOffer?.status));

  // 2. a second buyer offers on the same ad
  const offB = await api('/api/listings/' + L.id + '/offers', { token: buyerB.token, method: 'POST', body: { amount: 950 } });
  assert('a second person can also offer on the same ad', offB.status === 201, 'HTTP ' + offB.status);

  // 3. the seller accepts the first offer, in the browser
  await as(seller.token);
  await p.goto(BASE + '/#/my/offers', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('table.offers-table tbody tr', { timeout: 20000 });
  const onOffers = await p.evaluate(() => location.hash);
  assert('the seller is on the offers page', onOffers === '#/my/offers', onOffers);
  const accepted = await p.evaluate(() => {
    const tr = [...document.querySelectorAll('table.offers-table tbody tr')].find((r) => (r.textContent || '').includes('900'));
    const b = tr && [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'قبول');
    if (!b) return false; b.click(); return true;
  });
  assert('the seller can accept the offer', accepted, 'no accept button on the 900 row');
  await new Promise((r) => setTimeout(r, 1200));
  await p.screenshot({ path: dir + '/offer-seller-accepted-390.png' });
  const acceptedState = (await api('/api/my/offers', { token: buyerA.token })).d.offers.find((o) => o.listing_id === L.id);
  assert('the accepted offer is accepted', acceptedState?.status === 'accepted', acceptedState?.status);
  const otherState = (await api('/api/my/offers', { token: buyerB.token })).d.offers.find((o) => o.listing_id === L.id);
  assert('the other offer on the same ad is closed, not left hanging', otherState?.status === 'declined', otherState?.status);
  const listingAfter = (await api('/api/listings/' + L.id, { token: seller.token })).d;
  assert('the ad itself is no longer for sale', listingAfter?.status === 'sold', listingAfter?.status);
  const bNotes = (await api('/api/my/notifications', { token: buyerB.token })).d.notifications || [];
  assert('the person whose offer was closed is told why', bNotes.some((n) => (n.title || '').includes('الإعلان خلص')), JSON.stringify(bNotes.slice(0, 2)));

  // 4. an offer on the finished ad is refused, with words rather than a code
  const lateOffer = await api('/api/listings/' + L.id + '/offers', { token: buyerC.token, method: 'POST', body: { amount: 1100 } });
  assert('an ad that is sold takes no new offers', lateOffer.status === 400, 'HTTP ' + lateOffer.status);
  await as(buyerC.token);
  await p.goto(BASE + '/#/listing/' + L.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  const lateUi = await clickText('قدّم عرض');
  if (lateUi) {
    await p.waitForSelector('.modal input[type=number]', { timeout: 8000 }).catch(() => {});
    await p.type('.modal input[type=number]', '1100').catch(() => {});
    await clearToast();
    await p.evaluate(() => { const b = [...document.querySelectorAll('.modal button')].find((x) => (x.textContent || '').includes('ابعت')); if (b) b.click(); });
    const lateToast = await waitToast(6000);
    assert('and the buyer is told in Arabic that the ad is finished', lateToast.includes('خلص') || lateToast.includes('اتشال'), lateToast);
  } else {
    assert('the finished ad does not offer an offer button at all', true, 'no button');
  }

  // 4b. the ad finishes while the offer form is already open: the send must say so, in Arabic
  const L3 = await mk('تابلت — العرض هيتفتح ويخلص', 1500);
  const offC = await api('/api/listings/' + L3.id + '/offers', { token: buyerC.token, method: 'POST', body: { amount: 1400 } });
  await as(buyerB.token);
  await p.goto(BASE + '/#/listing/' + L3.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  assert('the second buyer opens the third ad', await clickText('قدّم عرض'), 'no offer button');
  await p.waitForSelector('.modal input[type=number]', { timeout: 8000 });
  await p.type('.modal input[type=number]', '1450');
  const acceptC = await api('/api/offers/' + offC.d.id + '/respond', { token: seller.token, method: 'POST', body: { action: 'accept' } });
  assert('meanwhile the seller accepted another offer on it', acceptC.status === 200, 'HTTP ' + acceptC.status);
  await clearToast();
  await p.evaluate(() => { const b = [...document.querySelectorAll('.modal button')].find((x) => (x.textContent || '').includes('ابعت')); if (b) b.click(); });
  const staleOfferToast = await waitToast(6000);
  assert('sending it anyway says the ad is finished, in Arabic', staleOfferToast.includes('خلص') || staleOfferToast.includes('اتشال'), staleOfferToast);

  // 5. the buyer confirms receipt, once
  await as(buyerA.token);
  await p.goto(BASE + '/#/my/offers', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('table.offers-table tbody tr', { timeout: 20000 });
  await clearToast();
  const confirmed = await p.evaluate(() => {
    const tr = [...document.querySelectorAll('table.offers-table tbody tr')].find((r) => (r.textContent || '').includes('موبايل'));
    const b = tr && [...tr.querySelectorAll('button')].find((x) => (x.textContent || '').includes('أكد الاستلام'));
    if (!b) return false; b.click(); return true;
  });
  assert('the buyer can confirm receipt', confirmed, 'no confirm button');
  await new Promise((r) => setTimeout(r, 1200));
  await p.screenshot({ path: dir + '/offer-buyer-confirmed-390.png' });
  const dealA = (await api('/api/my/offers', { token: buyerA.token })).d.offers.find((o) => o.listing_id === L.id);
  assert('the handover is recorded on the offer', !!dealA?.buyer_confirmed_at, JSON.stringify(dealA?.buyer_confirmed_at));
  const meA = (await api('/api/me', { token: buyerA.token })).d;
  const meS = (await api('/api/me', { token: seller.token })).d;
  assert('the closed deal counts for both sides', meA?.deals_completed >= 1 && meS?.deals_completed >= 1, `${meA?.deals_completed}/${meS?.deals_completed}`);

  // 6. confirming twice says so instead of failing silently
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('table.offers-table tbody tr', { timeout: 20000 });
  const secondConfirm = await api('/api/offers/' + dealA.id + '/confirm', { token: buyerA.token, method: 'POST', body: {} });
  assert('a second confirmation is refused', secondConfirm.status === 409, 'HTTP ' + secondConfirm.status);

  // 7. rating: the buyer who closed a deal can, a stranger cannot
  await as(buyerA.token);
  await p.goto(BASE + '/#/listing/' + L.id, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('h2', { timeout: 20000 });
  const rated = await api('/api/ratings', { token: buyerA.token, method: 'POST', body: { ratee_id: seller.user.id, listing_id: L.id, stars: 5, comment: 'تمام' } });
  assert('the buyer with a closed deal can rate the seller', rated.status === 201, 'HTTP ' + rated.status);
  const stranger = await api('/api/ratings', { token: buyerC.token, method: 'POST', body: { ratee_id: seller.user.id, listing_id: L.id, stars: 1, comment: 'مش شاري' } });
  assert('a stranger cannot rate on an ad they never dealt on', stranger.status === 403, 'HTTP ' + stranger.status);

  // 8. two accepts fired at the same moment: one ad, one deal
  const L2 = await mk('لابتوب — عرضين في نفس اللحظة', 2000);
  const o1 = await api('/api/listings/' + L2.id + '/offers', { token: buyerB.token, method: 'POST', body: { amount: 1800 } });
  const o2 = await api('/api/listings/' + L2.id + '/offers', { token: buyerC.token, method: 'POST', body: { amount: 1900 } });
  assert('two offers exist on the second ad', o1.status === 201 && o2.status === 201, `${o1.status}/${o2.status}`);
  const [r1, r2] = await Promise.all([
    api('/api/offers/' + o1.d.id + '/respond', { token: seller.token, method: 'POST', body: { action: 'accept' } }),
    api('/api/offers/' + o2.d.id + '/respond', { token: seller.token, method: 'POST', body: { action: 'accept' } }),
  ]);
  const okCount = [r1, r2].filter((r) => r.status === 200).length;
  assert('exactly one of two simultaneous accepts wins', okCount === 1, `${r1.status}/${r2.status}`);
  const loser = r1.status === 200 ? r2 : r1;
  assert('the losing accept is refused with a reason, not a crash', loser.status === 409 || loser.status === 400, 'HTTP ' + loser.status + ' ' + JSON.stringify(loser.d));
  const all2 = [...(await api('/api/my/offers', { token: buyerB.token })).d.offers, ...(await api('/api/my/offers', { token: buyerC.token })).d.offers].filter((o) => o.listing_id === L2.id);
  assert('the second ad ends with exactly one accepted offer', all2.filter((o) => o.status === 'accepted').length === 1, JSON.stringify(all2.map((o) => o.status)));

  assert('no script errors during the offer journey', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the offer journey ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
