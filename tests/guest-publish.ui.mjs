// P0-3: a visitor can fill the whole ad before being asked to sign in, and nothing is lost.
//
// Post.jsx used to bounce anyone without a session to #/login before the first field, so a new
// person could not even see the form. Now the form is open, the sign-in gate opens on «انشر», the
// form stays mounted underneath, and photos picked as a visitor wait in the browser until there is
// a session to upload them with. The server is untouched: publishing still needs a token.
import fs from 'node:fs';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (n, ok, d = '') => { if (!check(n, ok, d)) failed++; };

const crcTable = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function writePng(file, w, h, rgb) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { const row = y * (w * 3 + 1); for (let x = 0; x < w; x++) { const i = row + 1 + x * 3; raw[i] = rgb[0]; raw[i + 1] = (rgb[1] + y) % 256; raw[i + 2] = (rgb[2] + x) % 256; } }
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const dir = ensureOut();
const png = dir + '/p0-3-guest-photo.png';
writePng(png, 640, 480, [90, 40, 180]);

const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json().catch(() => ({})) };
};

// the server must keep refusing a publish with no session, whatever the screen now allows
const anon = await api('/api/listings', { method: 'POST', body: { title: 'x', price: 10, category_id: 1 } });
assert('the server still refuses a publish with no session', anon.status === 401 || anon.status === 403, 'HTTP ' + anon.status);

const phone = '010' + String(Date.now() % 100000000).padStart(8, '0');
const TITLE = 'كرسي مكتب مستعمل تجربة زائر';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
  let uploadCalls = 0;
  p.on('request', (r) => { if (r.url().includes('/api/uploads')) uploadCalls++; });

  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate(() => localStorage.clear());
  await p.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
  const landed = await p.waitForSelector('.cat-chip', { timeout: 8000 }).then(() => true).catch(() => false);
  const where = await p.evaluate(() => location.hash);
  assert('a visitor lands on the form itself, not on the login screen', where === '#/post' && landed, `${where} form=${landed}`);
  if (!landed) throw new Error('visitor never reached the form: ' + where);

  // fill all three steps as a guest
  await p.$eval('.cat-chip', (b) => b.click());
  const input = await p.$('.img-add input[type=file]');
  await input.uploadFile(png);
  await p.waitForSelector('.img-waiting', { timeout: 15000 }).catch(() => {});
  const waitLabel = await p.evaluate(() => (document.querySelector('.img-waiting') || {}).textContent || '');
  assert('a photo picked as a visitor says it uploads after sign-in', waitLabel.trim().length > 0, waitLabel);
  assert('nothing was uploaded without a session', uploadCalls === 0, String(uploadCalls));

  await p.$eval('button.btn-block', (b) => b.click());
  await p.waitForSelector('input[data-field=title]', { timeout: 10000 });
  await p.type('input[data-field=title]', TITLE);
  await p.type('input[data-field=price]', '750');
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  await p.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  const gov = await p.$eval('select[data-field=governorate]', (s) => [...s.options].map((o) => o.value).filter(Boolean)[0]);
  await p.select('select[data-field=governorate]', gov);
  await p.$eval('button.btn-primary[style*="flex"]', (b) => b.click());

  // the gate, with the form still behind it
  await p.waitForSelector('.gate-card', { timeout: 10000 }).catch(() => {});
  const gated = await p.evaluate(() => ({
    gate: !!document.querySelector('.gate-card'),
    review: document.body.innerText.includes('كرسي مكتب مستعمل تجربة زائر'),
    token: !!localStorage.getItem('souq_token'),
  }));
  assert('pressing publish as a visitor opens the sign-in gate', gated.gate === true, JSON.stringify(gated));
  assert('the gate is not a session: still no token', gated.token === false, JSON.stringify(gated));
  assert('every field is still there behind the gate', gated.review === true, JSON.stringify(gated));

  // create an account from inside the gate
  const tabs = await p.$$eval('.gate-card .tabs button', (bs) => bs.map((b) => b.textContent));
  await p.evaluate(() => { const bs = document.querySelectorAll('.gate-card .tabs button'); if (bs[2]) bs[2].click(); });
  await new Promise((r) => setTimeout(r, 250));
  const regFields = await p.$$('.gate-card input');
  assert('the gate offers registration, not only a login', regFields.length >= 3, JSON.stringify(tabs));
  await regFields[0].type('زائر تجربة');
  await regFields[1].type(phone);
  await regFields[2].type('482915'); // the server refuses 123456 and repeated digits
  const govSelect = await p.$('.gate-card select');
  if (govSelect) { const g2 = await p.$eval('.gate-card select', (s) => [...s.options].map((o) => o.value).filter(Boolean)[0]); await p.select('.gate-card select', g2); }
  await p.evaluate(() => { const b = [...document.querySelectorAll('.gate-card button.btn-primary')].pop(); if (b) b.click(); });
  await p.waitForSelector('.gate-card input[maxlength="4"]', { timeout: 15000 }).catch(() => {});
  const code = await p.evaluate(() => {
    const hint = [...document.querySelectorAll('.gate-card .hint')].map((h) => h.textContent).join(' ');
    const m = /(\d{4})/.exec(hint);
    return m ? m[1] : '';
  });
  assert('the gate shows the demo verification code', code.length === 4, code);
  const codeInput = await p.$('.gate-card input[maxlength="4"]');
  if (codeInput && code) { await codeInput.type(code); }
  await p.evaluate(() => { const b = [...document.querySelectorAll('.gate-card button.btn-primary')].pop(); if (b) b.click(); });
  // the recovery code screen is part of signing up: it has to be acknowledged
  await new Promise((r) => setTimeout(r, 900));
  await p.evaluate(() => { const b = [...document.querySelectorAll('.gate-card button.btn-primary')].pop(); if (b) b.click(); });

  const listingId = await p.waitForFunction(() => { const m = location.hash.match(/#\/listing\/(\d+)/); return m ? m[1] : false; }, { timeout: 30000 })
    .then((h) => h.jsonValue()).catch(() => null);
  assert('the ad publishes after signing in, with no re-entry', !!listingId, 'hash=' + (await p.evaluate(() => location.hash)));
  assert('the photo that was waiting did upload once the session existed', uploadCalls > 0, String(uploadCalls));

  const token = await p.evaluate(() => localStorage.getItem('souq_token'));
  if (listingId) {
    const d = await api('/api/listings/' + listingId);
    assert('the published ad carries the typed title', (d.d.title || '') === TITLE, d.d.title);
    assert('and the photo that waited for the session', Array.isArray(d.d.images) && String(d.d.images[0] || '').startsWith('/uploads/'), JSON.stringify(d.d.images));
    const mine = await api('/api/my/listings', { token });
    const list = mine.d.listings || mine.d || [];
    assert("it is in the new account's own listings", list.some((l) => Number(l.id) === Number(listingId)), JSON.stringify(list.map((l) => l.id)));
  }

  // closing the gate leaves a full visitor again, with the form untouched
  const p2 = await browser.newPage();
  await p2.setViewport({ width: 390, height: 844 });
  await p2.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p2.evaluate(() => localStorage.clear());
  await p2.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('.cat-chip', { timeout: 20000 });
  await p2.$eval('.cat-chip', (b) => b.click());
  await p2.$eval('button.btn-block', (b) => b.click());
  await p2.waitForSelector('input[data-field=title]', { timeout: 10000 });
  await p2.type('input[data-field=title]', 'مسودة الزائر');
  await p2.type('input[data-field=price]', '300');
  await p2.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  await p2.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  const g3 = await p2.$eval('select[data-field=governorate]', (s) => [...s.options].map((o) => o.value).filter(Boolean)[0]);
  await p2.select('select[data-field=governorate]', g3);
  await p2.$eval('button.btn-primary[style*="flex"]', (b) => b.click());
  await p2.waitForSelector('.gate-card', { timeout: 10000 }).catch(() => {});
  await p2.$eval('.gate-x', (b) => b.click());
  const after = await p2.evaluate(() => ({
    gate: !!document.querySelector('.gate-card'),
    token: !!localStorage.getItem('souq_token'),
    typed: document.body.innerText.includes('مسودة الزائر'),
    draft: (() => { try { return localStorage.getItem('souq_post_draft') || ''; } catch { return ''; } })(),
  }));
  assert('closing the gate leaves a plain visitor, not half a session', after.gate === false && after.token === false, JSON.stringify({ gate: after.gate, token: after.token }));
  assert('and the form still holds what was typed', after.typed === true && after.draft.includes('مسودة الزائر'), JSON.stringify({ typed: after.typed }));
  assert('the draft is kept for when they come back', after.draft.includes('مسودة الزائر'), after.draft.slice(0, 120));

  assert('no script errors in the guest flow', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the guest-to-publish journey ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
