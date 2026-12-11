import { startServer, startChrome, session, sleep } from './harness.mjs';
import fs from 'node:fs';
const PORT = 4785, DBG = 9464;
const dataDir = '/tmp/jdata-inv6', profile = '/tmp/jprofile-inv6';
fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const srv = await startServer({ port: PORT, dataDir });
const chrome = await startChrome(DBG, profile);
const B = `http://127.0.0.1:${PORT}`;
const j = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const meta = (await j('/api/meta')).j;
const buyer = (await j('/api/auth/login', 'POST', { phone: '01110000002', pin: '1234' })).j;
const seller = (await j('/api/auth/login', 'POST', { phone: '01110000001', pin: '1234' })).j;
const rent = (await j('/api/listings', 'POST', { title: 'كاميرا كانون للإيجار اليومي', price: 300, category_id: meta.categories[1].id, condition: 'جيد', governorate: 'القاهرة', listing_type: 'rent', rent_period: 'day' }, seller.token)).j;
console.log('rent listing', JSON.stringify(rent).slice(0, 80));
const rr = await j(`/api/listings/${rent.id}/rent-requests`, 'POST', { periods: 3, start_date: '2026-12-12', note: 'محتاجها لويك إند' }, buyer.token);
console.log('rent request', rr.s, JSON.stringify(rr.j).slice(0, 120));
const out = [];
const s = await session({ debugPort: DBG, width: 390, height: 844 });
const rec = async (name) => {
  const st = JSON.parse(await s.state());
  const empty = await s.evaluate(`(()=>{const e=document.querySelector('main .empty'); return e? e.innerText.trim().slice(0,50):null})()`);
  out.push({ name, ...st, empty });
  await s.shot(`/downloads/inv6-${name}.png`);
  console.log(name.padEnd(16), 'len=' + String(st.len).padStart(5), 'empty=' + (empty ? JSON.stringify(empty) : 'no '), '|', st.head.slice(0, 50));
};
try {
  await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(buyer.token)})`);
  await s.evaluate('location.reload()'); await sleep(3000);
  await s.nav('#/my/rentals', 1800); await rec('buyer-rentals');
  await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(seller.token)})`);
  await s.evaluate('location.reload()'); await sleep(2800);
  await s.nav('#/my/rentals', 1800); await rec('owner-rentals');
  // accept the rent request as owner
  const list = (await j('/api/rent-requests', 'GET', null, seller.token)).j;
  const reqId = (list.as_owner || list.owner || [])[0]?.id;
  console.log('owner requests', JSON.stringify(list).slice(0, 200));
  if (reqId) console.log('accept', (await j(`/api/rent-requests/${reqId}/respond`, 'POST', { action: 'accept' }, seller.token)).s);
  await s.nav('#/my/rentals', 1500); await rec('owner-rentals-accepted');
  await s.nav(`#/listing/${rent.id}`, 1800); await rec('rent-listing');
} catch (e) { console.log('ERR', e.message); }
await s.close(); chrome.kill('SIGKILL'); srv.kill('SIGTERM');
fs.writeFileSync('/tmp/inventory-6.json', JSON.stringify(out, null, 1));
process.exit(0);
