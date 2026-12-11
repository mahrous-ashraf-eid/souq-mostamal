// P0-2: photos leave the form as real uploads, not as base64 inside the listing.
//
// Before this, addImages() turned every pick into a data: URL with processImage(), kept up to eight
// of them in form.images, saved them all into localStorage as a draft, and shipped them inside the
// POST /api/listings JSON body. Nothing showed progress, and one bad file left the form with no way
// to retry it alone. This drives the real form in a real browser and checks:
//   - a picked photo uploads on its own and its thumbnail shows a progress bar while it goes,
//   - a second, broken file fails on its own with a retry button, and the good photo is untouched,
//   - the draft in localStorage holds /uploads paths and no data:image at all,
//   - the published listing's images are /uploads/... and the file really serves.
import fs from 'node:fs';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { BASE, CHROME, ensureOut, check, exitOnFailure } from '../test/helpers/ui-kit.mjs';

let failed = 0;
const assert = (name, ok, detail = '') => { if (!check(name, ok, detail)) failed++; };

// --- a real PNG, written by hand so the test carries no binary fixture -------------------------
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function writePng(file, w, h, rgb) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit, truecolour
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const i = row + 1 + x * 3;
      raw[i] = (rgb[0] + x) % 256; raw[i + 1] = (rgb[1] + y) % 256; raw[i + 2] = rgb[2];
    }
  }
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const dir = ensureOut();
const goodPng = dir + '/p0-2-photo.png';
const badFile = dir + '/p0-2-not-an-image.png';
writePng(goodPng, 800, 600, [40, 90, 200]);
fs.writeFileSync(badFile, 'this is not an image\n');

const login = async (phone, pin) => {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, pin }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.token) throw new Error(`login ${phone} -> HTTP ${r.status}`);
  return d.token;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  const tok = await login('01110000001', '1234');
  const p = await browser.newPage();
  await p.setViewport({ width: 390, height: 844 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e.message).slice(0, 120)));

  await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await p.evaluate((t) => localStorage.setItem('souq_token', t), tok);
  await p.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.cat-chip', { timeout: 20000 });

  // Watch the picker for the whole upload: did a progress bar ever appear, and were the thumbs
  // local blobs rather than base64 strings?
  await p.evaluate(() => {
    window.__obs = { progressSeen: 0, maxVal: -1, blobThumb: 0 };
    const scan = () => {
      document.querySelectorAll('.img-thumb [role="progressbar"]').forEach((el) => {
        window.__obs.progressSeen++;
        const v = Number(el.getAttribute('aria-valuenow'));
        if (Number.isFinite(v) && v > window.__obs.maxVal) window.__obs.maxVal = v;
      });
      document.querySelectorAll('.img-thumb img').forEach((img) => {
        if (img.getAttribute('src') && img.getAttribute('src').startsWith('blob:')) window.__obs.blobThumb = 1;
      });
    };
    new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    scan();
  });

  await p.$eval('.cat-chip', (b) => b.click());
  // a few-KB file on localhost can finish before any progress event fires; slow the wire so the
  // progress bar is driven by real reported bytes rather than by luck
  const cdp = await p.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: -1, uploadThroughput: 12 * 1024 });
  // one good photo and one broken file, picked together
  const input = await p.$('.img-add input[type=file]');
  assert('the picker has a file input to upload from', !!input);
  await input.uploadFile(goodPng, badFile);

  // wait until both thumbs have settled (no progress bar left)
  await p.waitForFunction(
    () => document.querySelectorAll('.img-thumb').length === 2
      && document.querySelectorAll('.img-thumb [role="progressbar"]').length === 0,
    { timeout: 30000 },
  ).catch(() => {});

  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const obs = await p.evaluate(() => window.__obs);
  const state = await p.evaluate(() => ({
    thumbs: document.querySelectorAll('.img-thumb').length,
    failed: document.querySelectorAll('.img-thumb-failed').length,
    retry: document.querySelectorAll('.img-errors .img-retry').length,
    errText: (document.querySelector('.img-errors .img-err') || {}).textContent || '',
    badge: document.querySelectorAll('.img-thumb-failed .img-failed-badge').length,
    draft: (() => { try { return localStorage.getItem('souq_post_draft') || ''; } catch { return ''; } })(),
  }));

  assert('a progress bar appeared on the thumbnail while the photo uploaded', obs.progressSeen > 0, JSON.stringify(obs));
  // and it moved on real bytes: XHR upload.onprogress reported the body sent (99 is the cap until
  // the server answers). A data-URL form would only ever show 0.
  assert('that bar moved on real byte progress', obs.maxVal >= 50, JSON.stringify(obs));
  assert('the thumbnail previews a local blob, not a base64 data URL', obs.blobThumb === 1, JSON.stringify(obs));
  assert('both picked files kept their own thumbnail', state.thumbs === 2, JSON.stringify(state));
  assert('the broken file failed on its own, without wiping the good photo', state.failed === 1, JSON.stringify(state));
  assert('the failed thumbnail says why, in words', state.errText.trim().length > 0, state.errText);
  assert('the failed thumbnail is marked as failed', state.badge === 1, JSON.stringify(state));
  assert('the failed photo offers its own retry button', state.retry === 1, JSON.stringify(state));
  assert('the draft holds an /uploads path', state.draft.includes('/uploads/'), state.draft.slice(0, 160));
  assert('the draft holds no base64 image at all', !state.draft.includes('data:image'), state.draft.slice(0, 160));

  // drop the broken one, finish the form, publish
  await p.$eval('.img-thumb-failed button', (b) => b.click());
  await p.waitForFunction(() => document.querySelectorAll('.img-thumb').length === 1, { timeout: 5000 }).catch(() => {});

  // A HEIC photo is what an iPhone produces by default, and the server refuses it on purpose. The
  // screen has to carry the sentence that tells the seller what to change, not "something went wrong":
  // that sentence is the entire value of the change, so this asserts the rendered text, not the key.
  const heicFile = dir + '/p0-2-iphone.heic';
  fs.writeFileSync(heicFile, Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from('mif1heic'), Buffer.alloc(64, 0x41),
  ]));
  const heicInput = await p.$('.img-add input[type=file]');
  await heicInput.uploadFile(heicFile);
  await p.waitForFunction(() => document.querySelectorAll('.img-thumb-failed').length === 1, { timeout: 20000 }).catch(() => {});
  const heicText = await p.evaluate(() => (document.querySelector('.img-errors .img-err') || {}).textContent || '');
  assert('a HEIC photo gets the sentence that says what to change', /HEIC/.test(heicText) && /Most Compatible/.test(heicText), heicText);
  assert('and not the generic "the photo was refused" line', !/الصورة مرفوضة/.test(heicText), heicText);
  // the sentence is the point of the change, so the screenshot has to show it, not the top of the form
  await p.evaluate(() => { const el = document.querySelector('.img-errors'); if (el) el.scrollIntoView({ block: 'center' }); });
  await new Promise((r) => setTimeout(r, 250));
  await p.screenshot({ path: dir + '/p0-2-heic-390.png' });
  await p.$eval('.img-thumb-failed button', (b) => b.click());
  await p.waitForFunction(() => document.querySelectorAll('.img-thumb').length === 1, { timeout: 5000 }).catch(() => {});
  // --- the two sentences a seller actually reads when an upload gets no usable answer ------------
  // The classifier is tested in tests/post-errors.test.mjs. This reads the DOM, because the promise to
  // the seller is the sentence on the screen, not the object the function returns.
  const dropFailed = async () => {
    await p.$eval('.img-thumb-failed button', (b) => b.click());
    await p.waitForFunction(() => document.querySelectorAll('.img-thumb-failed').length === 0, { timeout: 5000 }).catch(() => {});
  };
  const errSentence = () => p.evaluate(() => (document.querySelector('.img-errors .img-err') || {}).textContent || '');

  // case 1: the network is really gone. navigator.onLine goes false with the emulation, which is the
  // signal net-error.js reads.
  const offlineFile = dir + '/p0-2-offline.png';
  writePng(offlineFile, 120, 90, [90, 140, 200]);
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  let offlineInput = await p.$('.img-add input[type=file]');
  await offlineInput.uploadFile(offlineFile);
  await p.waitForFunction(() => document.querySelectorAll('.img-thumb-failed').length === 1, { timeout: 20000 }).catch(() => {});
  const offlineText = await errSentence();
  const navOnLine = await p.evaluate(() => navigator.onLine);
  assert('with the network really gone the browser reports offline', navOnLine === false, 'navigator.onLine=' + navOnLine);
  assert('and the seller reads the offline sentence, not "server busy"',
    /مفيش اتصال/.test(offlineText) && !/مشغول/.test(offlineText), offlineText);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await dropFailed();

  // case 2: the connection is up and the server answers 503 with its real body (measured shape:
  // {"error":"queue_full","retry_after":30,"message":...}). The seller must read the busy sentence
  // with the retry count, not the generic banner.
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/uploads*', requestStage: 'Request' }] });
  const onPaused = async (ev) => {
    await cdp.send('Fetch.fulfillRequest', {
      requestId: ev.requestId,
      responseCode: 503,
      responseHeaders: [
        { name: 'content-type', value: 'application/json' },
        { name: 'retry-after', value: '30' },
      ],
      body: Buffer.from(JSON.stringify({ error: 'queue_full', retry_after: 30, message: 'السيرفر مشغول' })).toString('base64'),
    }).catch(() => {});
  };
  cdp.on('Fetch.requestPaused', onPaused);
  const busyFile = dir + '/p0-2-busy.png';
  writePng(busyFile, 120, 90, [200, 120, 60]);
  const busyInput = await p.$('.img-add input[type=file]');
  await busyInput.uploadFile(busyFile);
  await p.waitForFunction(() => document.querySelectorAll('.img-thumb-failed').length === 1, { timeout: 20000 }).catch(() => {});
  const busyText = await errSentence();
  const stillOnline = await p.evaluate(() => navigator.onLine);
  assert('the connection stayed up for the 503 case', stillOnline === true, 'navigator.onLine=' + stillOnline);
  assert('a 503 queue_full reads as busy with its retry count, not as offline',
    /مشغول/.test(busyText) && /30/.test(busyText) && !/مفيش اتصال/.test(busyText), busyText);
  cdp.off('Fetch.requestPaused', onPaused);
  await cdp.send('Fetch.disable').catch(() => {});
  await dropFailed();

  await p.$eval('.btn-block', (b) => b.click());
  await p.waitForSelector('input[data-field=title]', { timeout: 10000 });
  await p.type('input[data-field=title]', 'موبايل تجربة رفع الصور');
  await p.type('input[data-field=price]', '1800');
  // step 2 -> step 3: the wide "next" button in the footer (the type buttons are also btn-primary)
  const nextBtn = 'button.btn-primary[style*="flex"]';
  await p.waitForFunction((sel) => { const b = document.querySelector(sel); return b && !b.disabled; }, { timeout: 10000 }, nextBtn)
    .catch(async () => {
      const tail = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(-400));
      throw new Error('step 2 never became valid: ' + tail);
    });
  await p.$eval(nextBtn, (b) => b.click());
  await p.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  const gov = await p.$eval('select[data-field=governorate]', (s) => [...s.options].map((o) => o.value).filter(Boolean)[0]);
  await p.select('select[data-field=governorate]', gov);
  await p.waitForFunction((sel) => { const b = document.querySelector(sel); return b && !b.disabled; }, { timeout: 10000 }, nextBtn).catch(() => {});
  await p.$eval(nextBtn, (b) => b.click());

  const listingId = await p.waitForFunction(
    () => { const m = location.hash.match(/#\/listing\/(\d+)/); return m ? m[1] : false; },
    { timeout: 30000 },
  ).then((h) => h.jsonValue()).catch(() => null);
  assert('the listing published and opened', !!listingId, 'hash=' + (await p.evaluate(() => location.hash)));

  if (listingId) {
    const d = await fetch(BASE + '/api/listings/' + listingId).then((r) => r.json()).catch(() => ({}));
    const imgs = Array.isArray(d.images) ? d.images : [];
    assert('the listing carries exactly one photo', imgs.length === 1, JSON.stringify(imgs).slice(0, 160));
    assert('the photo is an /uploads path, not a data URL', typeof imgs[0] === 'string' && imgs[0].startsWith('/uploads/'), String(imgs[0]).slice(0, 80));
    const served = imgs[0] ? await fetch(BASE + imgs[0]).then((r) => ({ ok: r.ok, type: r.headers.get('content-type') })).catch(() => ({})) : {};
    assert('that path really serves an image', !!served.ok && /image\//.test(served.type || ''), JSON.stringify(served));
  }

  // --- F15: five picked photos must not leave the browser as five requests at once ---------------
  // nginx answers 2r/s with a burst, so a fan-out of eight makes half of a new seller's first action
  // come back 429. Post.jsx now queues them two at a time. This counts what actually leaves the
  // browser, by holding each /api/uploads request and watching how many are held at once.
  await p.evaluate(() => { location.hash = '#/post'; });
  await p.waitForSelector('.img-add input[type=file]', { timeout: 20000 });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/uploads*', requestStage: 'Request' }] });
  let inFlight = 0; let peak = 0; let released = 0;
  const held = [];
  const onHold = (ev) => { inFlight += 1; peak = Math.max(peak, inFlight); held.push(ev.requestId); };
  cdp.on('Fetch.requestPaused', onHold);
  const queueFiles = [];
  for (let i = 0; i < 5; i++) {
    const f = dir + '/p0-2-queue-' + i + '.png';
    writePng(f, 60, 60, [30 + i * 20, 70, 140]);
    queueFiles.push(f);
  }
  const qInput = await p.$('.img-add input[type=file]');
  await qInput.uploadFile(...queueFiles);
  const releaseHeld = async () => {
    while (held.length) {
      const id = held.shift();
      inFlight -= 1;
      released += 1;
      await cdp.send('Fetch.fulfillRequest', {
        requestId: id,
        responseCode: 201,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ files: [{ url: '/uploads/queue-' + released + '.png', width: 60, height: 60, bytes: 400 }] })).toString('base64'),
      }).catch(() => {});
    }
  };
  for (let round = 0; round < 15 && released < 5; round++) {
    await new Promise((r) => setTimeout(r, 250));
    await releaseHeld();
  }
  cdp.off('Fetch.requestPaused', onHold);
  await cdp.send('Fetch.disable').catch(() => {});
  assert('five picked photos never put more than two uploads in flight', peak <= 2, 'peak=' + peak);
  assert('and all five still uploaded', released === 5, 'released=' + released + ' peak=' + peak);

  // --- F16: a photo deleted while it was still queued must never be uploaded -------------------
  // In the broken version the screen was already right: three thumbnails, and behind them four uploads
  // on the wire and four paths in the published listing. Nobody sees that, so this asserts the server
  // side and the SAVED listing, not the screen.
  const p2 = await browser.newPage();
  await p2.setViewport({ width: 390, height: 844 });
  await p2.evaluateOnNewDocument((t) => localStorage.setItem('souq_token', t), tok);
  await p2.goto(BASE + '/#/post', { waitUntil: 'domcontentloaded' });
  await p2.waitForSelector('.cat-chip', { timeout: 20000 });
  const cdp2 = await p2.createCDPSession();
  await cdp2.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/uploads*', requestStage: 'Request' }] });
  const held2 = [];
  let served2 = 0;
  const onHold2 = (ev) => { held2.push(ev.requestId); };
  cdp2.on('Fetch.requestPaused', onHold2);
  const rmFiles = [0, 1, 2].map((i) => {
    const f = dir + '/p0-2-rm-' + i + '.png';
    writePng(f, 60, 60, [50 + i * 30, 100, 160]);
    return f;
  });
  const rmInput = await p2.$('.img-add input[type=file]');
  await rmInput.uploadFile(...rmFiles);
  await p2.waitForFunction(() => document.querySelectorAll('.img-thumb').length === 3, { timeout: 10000 });
  // two are on the wire (the queue is 2), the third is still waiting: delete that one
  for (let i = 0; i < 20 && held2.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  await p2.evaluate(() => { const t = document.querySelectorAll('.img-thumb'); if (t[2]) t[2].querySelector('button').click(); });
  await p2.waitForFunction(() => document.querySelectorAll('.img-thumb').length === 2, { timeout: 5000 }).catch(() => {});
  for (let round = 0; round < 25 && served2 < 3; round++) {
    await new Promise((r) => setTimeout(r, 200));
    while (held2.length) {
      const id = held2.shift();
      served2 += 1;
      // let it reach the real server: the saved listing has to carry real /uploads paths
      await cdp2.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
    }
  }
  cdp2.off('Fetch.requestPaused', onHold2);
  await cdp2.send('Fetch.disable').catch(() => {});
  assert('a deleted queued photo is never uploaded', served2 === 2, 'uploads=' + served2);

  await p2.$eval('.cat-chip', (b) => b.click());
  await p2.$eval('.btn-block', (b) => b.click());
  await p2.waitForSelector('input[data-field=title]', { timeout: 10000 });
  await p2.$eval('input[data-field=title]', (el) => { el.value = ''; });
  await p2.type('input[data-field=title]', 'حذف صورة من الطابور');
  await p2.$eval('input[data-field=price]', (el) => { el.value = ''; });
  await p2.type('input[data-field=price]', '1500');
  const next2 = 'button.btn-primary[style*="flex"]';
  await p2.waitForFunction((sel) => { const b = document.querySelector(sel); return b && !b.disabled; }, { timeout: 10000 }, next2).catch(() => {});
  await p2.$eval(next2, (b) => b.click());
  await p2.waitForSelector('select[data-field=governorate]', { timeout: 10000 });
  const gov2 = await p2.$eval('select[data-field=governorate]', (sel) => [...sel.options].map((o) => o.value).filter(Boolean)[0]);
  await p2.select('select[data-field=governorate]', gov2);
  await p2.waitForFunction((sel) => { const b = document.querySelector(sel); return b && !b.disabled; }, { timeout: 10000 }, next2).catch(() => {});
  await p2.$eval(next2, (b) => b.click());
  const lid2 = await p2.waitForFunction(
    () => { const m = location.hash.match(/#.listing.(\d+)/); return m ? m[1] : false; },
    { timeout: 30000 },
  ).then((h) => h.jsonValue()).catch(() => null);
  const saved2 = lid2 ? await fetch(BASE + '/api/listings/' + lid2).then((r) => r.json()).catch(() => ({})) : {};
  const imgs2 = Array.isArray(saved2.images) ? saved2.images : [];
  assert('the saved listing carries the two photos that were left, not the deleted one', imgs2.length === 2, JSON.stringify(imgs2).slice(0, 200));
  await p2.close();

  assert('the form threw no script errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  assert('the upload flow ran to the end', false, e.message);
} finally {
  await browser.close();
}
exitOnFailure(failed);
