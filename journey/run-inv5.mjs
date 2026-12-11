import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4784, DBG = 9463;
const dataDir = '/tmp/jdata-inv5', profile = '/tmp/jprofile-inv5';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const meta = (await j('/api/meta')).j;
const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
const T = buyer.token, ST = seller.token;
const log = (...a) => console.log(...a);
log('saved-search', (await j('/api/saved-searches', 'POST', { label: 'آيفون تحت 20 ألف', query: { q: 'آيفون', max: 20000 } }, T)).s);
log('wanted', (await j('/api/wanted', 'POST', { title: 'محتاج لابتوب للشغل', category_id: meta.categories[1].id, max_budget: 15000, governorate: 'القاهرة', description: 'i5 أو i7' }, T)).s);
log('offer', (await j('/api/listings/1/offers', 'POST', { amount: 22000, note: 'كاش النهاردة' }, T)).s);
log('fav', (await j('/api/listings/1/favorite', 'POST', null, T)).s);
// rent listing created by the buyer? need a rent listing owned by someone else
const rent = (await j('/api/listings', 'POST', { title: 'كاميرا كانون للإيجار اليومي', price: 300, category_id: meta.categories[1].id, condition: 'جيد', governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day' }, ST)).j;
log('rent listing', JSON.stringify(rent).slice(0, 120));
if (rent?.id) log('rent request', (await j(`/api/listings/${rent.id}/rent-requests`, 'POST', { periods: 3, rate: 300 }, T)).s);
const out = [];
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const rec = async (name, shot) => {
  const st = JSON.parse(await s.state());
  const empty = await s.evaluate(`(()=>{const e=document.querySelector('main .empty'); return e? e.innerText.trim().slice(0,50):null})()`);
  out.push({ name, ...st, empty });
  if (shot) await s.shot(`/downloads/inv5-${name}.png`);
  console.log(name.padEnd(18), 'len=' + String(st.len).padStart(5), 'empty=' + (empty ? JSON.stringify(empty) : 'no '), '|', st.head.slice(0, 55));
};
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(T)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  for (const [name, hash] of [['my-offers', '#/my/offers'], ['my-searches', '#/my/searches'], ['my-wanted', '#/my/wanted'], ['my-favorites', '#/my/favorites'], ['my-rentals', '#/my/rentals'], ['my-stats', '#/my/stats'], ['notifications', '#/notifications'], ['wanted-feed', '#/wanted']]) {
    await s.nav(hash, 1800); await rec(name, true);
  }
  // seller side: rental requests inbox
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(ST)})`);
  await s.evaluate('location.reload()'); await sleep(2800);
  await s.nav('#/my/rentals', 1800); await rec('seller-rentals', true);
  await s.nav('#/my/offers', 1800); await rec('seller-offers', true);
  await s.nav('#/notifications', 1800); await rec('seller-notifs', true);
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
fs.writeFileSync('/tmp/inventory-5.json', JSON.stringify(out, null, 1));
process.exit(0);
