// P0-2 in the chat: a photo goes up as bytes and the message carries the /chat-media path.
//
// Chat.jsx used to send the whole photo as a base64 data URL inside the message JSON, the same fault
// the publish form had. The server already has the path form: upload first (?kind=chat), then post
// the path as the message, and the message endpoint writes the media row with the ids that only exist
// after the message is created. That is the part worth proving, because moving the web onto the path
// without those ids would only move the problem.
//
// Checked here, in a real browser and against the database the server just wrote:
//   - the photo uploads with a real progress bar, and the thread shows a /chat-media photo,
//   - the media row carries message_id and conversation_id, kind=chat, owned by the sender,
//   - a rejected photo does not hold the text box: the typed text survives, the strip offers its own
//     retry, and the text message still sends.
import fs from 'node:fs';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import Database from 'better-sqlite3';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (name, ok, detail = '') => { if (!check(name, ok, detail)) failed++; };

const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function writePng(file, w, h, rgb) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { const i = row + 1 + x * 3; raw[i] = (rgb[0] + y) % 256; raw[i + 1] = rgb[1]; raw[i + 2] = (rgb[2] + x) % 256; }
  }
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const dir = ensureOut();
const goodPng = dir + '/p0-2-chat-photo.png';
const badFile = dir + '/p0-2-chat-not-an-image.png';
writePng(goodPng, 700, 500, [200, 60, 40]);
fs.writeFileSync(badFile, 'this is not an image\n');

const api = async (path, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
};
const login = async (phone, pin) => (await api('/api/auth/login', { method: 'POST', body: { phone, pin } })).d.token;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const sellerTok = await login('01110000001', '1234');
  const buyerTok = await login('01110000002', '1234');
  const mine = await api('/api/my/listings', { token: sellerTok });
  const listing = (mine.d.listings || mine.d || []).find((l) => l.status === 'active') || (mine.d.listings || mine.d || [])[0];
  assert('the seller has an active listing to talk about', !!listing, JSON.stringify(mine.d).slice(0, 120));

  const conv = await api(`/api/listings/${listing.id}/chat`, { token: buyerTok, method: 'POST' });
  const convId = conv.d.id || conv.d.conversation_id;
  assert('the buyer can open a conversation', !!convId, JSON.stringify(conv.d).slice(0, 120));

  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));
  // what the browser actually put on the wire: the photo must not ride inside the message JSON
  const posted = [];
  p.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/conversations/')) posted.push(r.postData() || ''); });
  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), buyerTok);
  await p.goto(BASE + '/#/chat/' + convId, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.chat-input input[type=file]', { timeout: 20000 });

  await p.evaluate(() => {
    window.__obs = { seen: 0, maxVal: -1 };
    const scan = () => document.querySelectorAll('.chat-imgup [role=progressbar]').forEach((el) => {
      window.__obs.seen++;
      const v = Number(el.getAttribute('aria-valuenow'));
      if (Number.isFinite(v) && v > window.__obs.maxVal) window.__obs.maxVal = v;
    });
    new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    scan();
  });

  // slow the wire so the progress bar is driven by reported bytes, not by a lucky race
  const cdp = await p.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: -1, uploadThroughput: 12 * 1024 });
  const input = await p.$('.chat-input input[type=file]');
  await input.uploadFile(goodPng);
  // the thread loads the photo through an authenticated fetch and shows it from a blob URL, so the
  // proof is a decoded image in the bubble, not a /chat-media src attribute
  await p.waitForFunction(() => {
    const img = document.querySelector('.chat-msgs .msg img');
    return !!img && img.complete && img.naturalWidth > 0;
  }, { timeout: 20000 }).catch(() => {});
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const obs = await p.evaluate(() => window.__obs);
  const shown = await p.evaluate(() => {
    const img = document.querySelector('.chat-msgs .msg img');
    return img ? { src: img.getAttribute('src'), w: img.naturalWidth, h: img.naturalHeight } : null;
  });
  assert('the photo uploads with a progress bar of its own', obs.seen > 0, JSON.stringify(obs));
  assert('that bar moves on real byte progress', obs.maxVal >= 50, JSON.stringify(obs));
  const dump = await p.evaluate(() => ({
    bubbles: document.querySelectorAll('.chat-msgs .msg').length,
    imgs: [...document.querySelectorAll('.chat-msgs img')].map((i) => i.getAttribute('src')),
    text: (document.querySelector('.chat-msgs') || {}).innerText || '',
    hash: location.hash,
  }));
  assert('the thread shows the uploaded photo, decoded', !!shown && shown.w > 0, JSON.stringify({ shown, dump }).slice(0, 300));

  const thread = await api(`/api/conversations/${convId}/messages`, { token: buyerTok });
  const msgs = thread.d.messages || thread.d || [];
  const last = msgs[msgs.length - 1] || {};
  const lastBody = String(last.body || '');
  assert('the stored message is a path, not a base64 blob', lastBody.startsWith('/chat-media/'), lastBody.slice(0, 60));
  assert('the message carries no data:image at all', !lastBody.includes('data:image'), lastBody.slice(0, 60));
  assert('the photo never travelled as base64 in the message request',
    posted.length > 0 && !posted.some((b) => b.includes('data:image')), JSON.stringify(posted.map((b) => b.slice(0, 40))));

  // the row the server wrote for that file: linked to the message and the conversation it went to
  const row = (() => {
    try {
      const db = new Database(process.env.SOUQ_DB, { readonly: true });
      const r = db.prepare('SELECT user_id, kind, key, message_id, conversation_id FROM media WHERE key=?').get(lastBody);
      db.close();
      return r || null;
    } catch (e) { return { error: e.message }; }
  })();
  assert('the media row exists for that path', !!row && !row.error && row.key === lastBody, JSON.stringify(row));
  assert('the media row is kind=chat', !!row && row.kind === 'chat', JSON.stringify(row));
  assert('the media row is linked to the message that was just sent', !!row && Number(row.message_id) === Number(last.id), JSON.stringify({ row, msgId: last.id }));
  assert('the media row is linked to the conversation', !!row && Number(row.conversation_id) === Number(convId), JSON.stringify({ row, convId }));

  // a rejected photo must not hold the message box
  await p.type('.chat-input input:not([type=file])', 'لسه هنا');
  const bad = await p.$('.chat-input input[type=file]');
  await bad.uploadFile(badFile);
  await p.waitForSelector('.chat-imgup-failed', { timeout: 30000 }).catch(() => {});
  const strip = await p.evaluate(() => ({
    failed: !!document.querySelector('.chat-imgup-failed'),
    err: (document.querySelector('.chat-imgup-failed .img-err') || {}).textContent || '',
    retry: !!document.querySelector('.chat-imgup-failed .img-retry'),
    text: (document.querySelector('.chat-input input:not([type=file])') || {}).value || '',
  }));
  assert('a rejected photo says so in its own strip', strip.failed && strip.err.trim().length > 0, JSON.stringify(strip));
  assert('that strip offers a retry of its own', strip.retry === true, JSON.stringify(strip));
  assert('the typed text survived the failed photo', strip.text === 'لسه هنا', JSON.stringify(strip));

  await p.evaluate(() => {
    const b = [...document.querySelectorAll('.chat-input button')].find((x) => !x.disabled);
    if (b) b.click();
  });
  await new Promise((s) => setTimeout(s, 800));
  const after = await api(`/api/conversations/${convId}/messages`, { token: buyerTok });
  const afterMsgs = after.d.messages || after.d || [];
  const gotText = afterMsgs.some((m) => String(m.body || '') === 'لسه هنا');
  assert('the text message still sends after a failed photo', gotText, JSON.stringify(afterMsgs.map((m) => String(m.body || '').slice(0, 20))).slice(0, 160));
  assert('the chat threw no script errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the chat upload flow ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
