import { startServer, startChrome, session, sleep } from './harness.mjs';
const PORT = 38204, CDP = 9314;
const server = await startServer({ port: PORT, dataDir: '/tmp/jdata-edge' });
const chrome = await startChrome(CDP, '/tmp/jprofile-edge');
const B = `http://127.0.0.1:${PORT}`;
const ph = '01277009500';
const code = (await (await fetch(`${B}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: ph }) })).json()).demo_code;
const reg = (await (await fetch(`${B}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'حالات حافة', phone: ph, pin: '482916', code }) })).json());
const tok = reg.token;
const s = await session({ debugPort: CDP, width: 390, height: 900, scale: 2 });
const out = {};
await s.evaluate(`location.href=${JSON.stringify(B + '/#/')}`); await sleep(2500);
await s.evaluate(`localStorage.setItem('souq_token', ${JSON.stringify(tok)})`);
await s.evaluate('location.reload()'); await sleep(3000);

// 1) offline in the middle of a request
await s.nav('#/browse', 1500);
await s.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await s.evaluate(`(()=>{const a=[...document.querySelectorAll('main a[href*="#/listing/"]')][0]; if(a) a.click(); return 'opened while offline'})()`);
await sleep(2500);
out.offline = await s.state();
await s.shot('/downloads/edge-1-offline.png');
await s.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await sleep(800);
out.offlineRecovered = await s.state();

// 2) double tap on publish
await s.nav('#/post', 1600);
await s.typeInto('input:not([type=number])', 'تليفزيون ٣٢ بوصة');
await s.clickText(/موبايلات|أجهزة|أثاث/); await sleep(500);
await s.clickText(/التالي/); await sleep(800);
await s.typeInto('input[type=number]', '2500');
await s.clickText(/التالي/); await sleep(800);
await s.evaluate(`(()=>{const sel=document.querySelector('select'); if(sel){sel.selectedIndex=1; sel.dispatchEvent(new Event('change',{bubbles:true}));} return 'gov'})()`);
await sleep(400);
await s.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/انشر|نشر الإعلان/.test(x.textContent)); if(!b) return 'no publish'; b.click(); b.click(); b.click(); return 'clicked 3x';})()`);
await sleep(3000);
const mine = await (await fetch(`${B}/api/my/listings`, { headers: { Authorization: 'Bearer ' + tok } })).json();
out.doublePublish = { count: (mine.listings || []).length, titles: (mine.listings || []).map(l => l.title), state: JSON.parse(await s.state()) };
await s.shot('/downloads/edge-2-double-publish.png');

// 3) browser back after publishing
await s.evaluate('history.back()'); await sleep(2000);
out.afterBack = JSON.parse(await s.state());
await s.shot('/downloads/edge-3-back.png');

// 4) a listing deleted while its page is open
const list = await (await fetch(`${B}/api/listings?limit=5`)).json();
const other = (list.listings || [])[0];
await s.nav(`#/listing/${other.id}`, 2000);
const del = await fetch(`${B}/api/listings/${other.id}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + tok } });
out.deletedWhileOpen = { del: del.status, state: JSON.parse(await s.state()) };
await s.evaluate(`(()=>{const b=document.querySelector('.fav-btn'); if(b){b.click(); return 'tapped fav'} return 'no fav'})()`);
await sleep(1200);
out.deletedTapFav = JSON.parse(await s.state());
await s.shot('/downloads/edge-4-deleted.png');

// 5) bad form data straight to the API (what a broken client would send)
const bad = async (body) => (await fetch(`${B}/api/listings`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify(body) })).json();
out.badData = {
  hugePrice: await bad({ title: 'تست', price: 1e12, category_id: 1, governorate: 'القاهرة' }),
  nanPrice: await bad({ title: 'تست', price: 'abc', category_id: 1, governorate: 'القاهرة' }),
  longTitle: await bad({ title: 'ا'.repeat(400), price: 100, category_id: 1, governorate: 'القاهرة' }),
  noCategory: await bad({ title: 'تست', price: 100, governorate: 'القاهرة' }),
};

await s.close(); chrome.kill('SIGKILL'); server.kill('SIGTERM');
console.log(JSON.stringify(out, null, 1));
process.exit(0);
