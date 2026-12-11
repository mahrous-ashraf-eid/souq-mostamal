// The image path and the listing form, attacked from the outside.
//
// The screen is not the guard: anyone with the app's token can post bytes and JSON straight at the
// server. This file sends what a broken or hostile client would send — a text file named .jpg, an
// SVG with a script in it, a 4 MB phone photo and an 11 MB file, a 20000x20000 liar, five files at once, a filename full of ../ — and then sends
// listings with a negative price, a price of 1e10, a title of two letters and a governorate that
// does not exist. Every one of them must be refused by the server, by name.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-uploadsec-'));
const port = await freePort();
const env = {
  ...process.env, PORT: String(port), SOUQ_DB: path.join(dir, 'souq.db'),
  SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1',
  SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000', SOUQ_DEMO_CODES: '1',
};
const child = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;

const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { s: r.status, j };
};

const upload = async (blob, filename, tok, extra = []) => {
  const fd = new FormData();
  fd.append('file', blob, filename);
  for (const [i, f] of extra.entries()) fd.append('file', f.blob, f.filename);
  const headers = tok ? { Authorization: `Bearer ${tok}` } : {};
  const r = await fetch(`${base}/api/uploads`, { method: 'POST', body: fd, headers });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { s: r.status, j };
};

try {
  for (let i = 0; i < 80; i++) { try { const r = await fetch(`${base}/api/meta`); if (r.ok) break; } catch { /* booting */ } await new Promise((r) => setTimeout(r, 250)); }

  const stamp = String(Date.now()).slice(-7);
  const started = await call('/api/auth/otp/start', 'POST', { phone: '0109' + stamp });
  const done = await call('/api/auth/otp/confirm', 'POST', { phone: '0109' + stamp, code: started.j.demo_code });
  const token = done.j.token;
  ok('an account signed in', !!token);

  const meta = (await call('/api/meta')).j;
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer();

  // ---- the upload endpoint ----
  const noAuth = await upload(new Blob([png], { type: 'image/png' }), 'a.png', null);
  ok('an anonymous upload is refused', noAuth.s === 401, String(noAuth.s));

  const jsonBody = await call('/api/uploads', 'POST', { image: 'not multipart' }, token);
  ok('a JSON body instead of multipart is refused', jsonBody.s === 415, String(jsonBody.s));

  const textAsImage = await upload(new Blob([Buffer.from('this is not an image at all')], { type: 'image/png' }), 'evil.png', token);
  ok('a text file wearing a .png name is refused', textAsImage.s === 400, `${textAsImage.s} ${JSON.stringify(textAsImage.j).slice(0, 80)}`);

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><script>alert(1)</script><rect width="40" height="30" fill="red"/></svg>';
  const svgUp = await upload(new Blob([Buffer.from(svg)], { type: 'image/svg+xml' }), 'x.svg', token);
  const svgStored = JSON.stringify(svgUp.j || {});
  ok('an SVG with a script never comes back as an SVG', svgUp.s === 400 || !/svg/i.test(svgStored), `${svgUp.s} ${svgStored.slice(0, 90)}`);
  if (svgUp.s === 201) ok('a rasterised SVG is stored as webp', /\.webp$/.test(svgUp.j.files?.[0]?.url || ''), JSON.stringify(svgUp.j).slice(0, 120));

  // The cap was 2MB, which refused the ordinary photo an iPhone takes: a 4.17MB JPEG got 413
  // (max_bytes 2097152) before this change. It is 10MB now, so the first case below is a real
  // phone-shaped JPEG that used to be refused, and the second is over the new ceiling.
  const phoneJpeg = await sharp({ create: { width: 4032, height: 3024, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg({ quality: 62 }).toBuffer();
  ok('the phone-JPEG fixture is a real multi-megabyte file', phoneJpeg.length > 3 * 1024 * 1024 && phoneJpeg.length < 10 * 1024 * 1024, String(phoneJpeg.length));
  const phoneUp = await upload(new Blob([phoneJpeg], { type: 'image/jpeg' }), 'IMG_0001.JPG', token);
  ok('a 3-5 MB phone JPEG is accepted (it used to get 413)', phoneUp.s === 201, `${phoneUp.s} ${JSON.stringify(phoneUp.j).slice(0, 120)}`);
  // "1600px" means 1600: the 4032x3024 fixture fits inside a 1600 box as 1600x1200, and `<= 1600`
  // would also pass on a 200px thumbnail, which is the opposite of what this label promises.
  // The response's width/height are arithmetic on the SOURCE metadata (`Math.min(meta.width, 1600)`),
  // not a measurement of what was stored, so a test that only reads the JSON measures the formula: it
  // stays at 1600 even when the resize is set to 800. The stored bytes are what has to be 1600x1200.
  const phoneUrl = phoneUp.j?.files?.[0]?.url || '';
  const phoneStored = phoneUrl ? Buffer.from(await (await fetch(base + phoneUrl)).arrayBuffer()) : Buffer.alloc(0);
  const phoneMeta = phoneStored.length ? await sharp(phoneStored).metadata() : {};
  // The API must not answer a size it computed: the number it reports and the bytes it wrote have to
  // agree. That is the assertion that could not fail before the server was fixed, because both sides
  // of it were the same formula.
  ok('the size it reports is the size it stored', phoneUp.j?.files?.[0]?.width === phoneMeta.width && phoneUp.j?.files?.[0]?.height === phoneMeta.height, `reported ${phoneUp.j?.files?.[0]?.width}x${phoneUp.j?.files?.[0]?.height}, stored ${phoneMeta.width}x${phoneMeta.height}`);
  ok('the accepted phone JPEG comes back as a 1600px webp', /^\/uploads\/img-[a-z0-9-]+\.webp$/.test(phoneUrl) && phoneMeta.width === 1600 && phoneMeta.height === 1200, `reported ${phoneUp.j?.files?.[0]?.width}x${phoneUp.j?.files?.[0]?.height}, stored ${phoneMeta.width}x${phoneMeta.height} ${phoneMeta.format || ''}`);

  // An EXIF-rotated photo is where a computed size and a measured one part company: the source is
  // 400x200 with orientation 6, so the stored file is 200x400 while `Math.min(source, 1600)` reports
  // 400x200. That makes this the assertion that catches the arithmetic coming back, without grepping
  // the source for a formula.
  const rotated = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#7a4' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const rotUp = await upload(new Blob([rotated], { type: 'image/jpeg' }), 'rotated.jpg', token);
  const rotUrl = rotUp.j?.files?.[0]?.url || '';
  const rotStored = rotUrl ? Buffer.from(await (await fetch(base + rotUrl)).arrayBuffer()) : Buffer.alloc(0);
  const rotMeta = rotStored.length ? await sharp(rotStored).metadata() : {};
  ok('an EXIF-rotated photo reports the size it stored, not the size it read',
    rotUp.s === 201 && rotMeta.width === 200 && rotMeta.height === 400 && rotUp.j?.files?.[0]?.width === rotMeta.width && rotUp.j?.files?.[0]?.height === rotMeta.height,
    `${rotUp.s} reported ${rotUp.j?.files?.[0]?.width}x${rotUp.j?.files?.[0]?.height}, stored ${rotMeta.width}x${rotMeta.height}`);

  const over = Buffer.concat([phoneJpeg, Buffer.alloc(11 * 1024 * 1024)]);
  const overUp = await upload(new Blob([over], { type: 'image/jpeg' }), 'huge.jpg', token);
  ok('a file over the 10 MB cap is refused as too large', overUp.s === 413, `${overUp.s} ${JSON.stringify(overUp.j).slice(0, 80)}`);
  ok('the refusal states the cap it applied', overUp.j?.max_bytes === 10 * 1024 * 1024, String(overUp.j?.max_bytes));

  // A small file that claims 20000x20000 must die on the dimension guard, not on memory: the answer
  // has to come back fast and the process has to still be serving afterwards.
  const tinyPng = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 5, g: 9, b: 200 } } }).png().toBuffer();
  const liar = Buffer.from(tinyPng); liar.writeUInt32BE(20000, 16); liar.writeUInt32BE(20000, 20);
  const t0 = Date.now();
  const liarUp = await upload(new Blob([liar], { type: 'image/png' }), 'liar.png', token);
  const liarMs = Date.now() - t0;
  ok('a 10-byte-header PNG claiming 20000x20000 is refused', liarUp.s === 400, `${liarUp.s} ${JSON.stringify(liarUp.j).slice(0, 80)}`);
  ok('and it is refused before the decoder allocates (under 1s, not a memory death)', liarMs < 1000, `${liarMs}ms`);
  const stillUp = await call('/api/meta');
  ok('the server is still serving after the dimension bomb', stillUp.s === 200, String(stillUp.s));

  // An iPhone HEIC photo: refused, but as a named case with advice, not as "invalid image".
  const heicBytes = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from('mif1heic'), Buffer.alloc(64, 0x41)]);
  const heicUp = await upload(new Blob([heicBytes], { type: 'image/heic' }), 'IMG_0002.HEIC', token);
  ok('a HEIC photo is refused by name, not as a broken image', heicUp.s === 415 && heicUp.j?.error === 'heic_not_supported', `${heicUp.s} ${JSON.stringify(heicUp.j).slice(0, 120)}`);
  ok('and the refusal tells the seller what to do', /Most Compatible|المتصفح/.test(String(heicUp.j?.message || '')), String(heicUp.j?.message));

  // The shape security found: a GIF whose canvas says 1x1 while its frame says 6000x6000. The header
  // guard reads 1x1; the decode limit is what refuses it. Posted as multipart, on the door a phone uses,
  // and nothing may land on disk.
  const uploadsDir = path.join(dir, 'data', 'uploads');
  const before = fs.readdirSync(uploadsDir).length;
  const bigGif = await sharp({ create: { width: 6000, height: 6000, channels: 3, background: '#3a7' } }).gif().toBuffer();
  const lying = Buffer.from(bigGif); lying.writeUInt16LE(1, 6); lying.writeUInt16LE(1, 8);
  const lieUp = await upload(new Blob([lying], { type: 'image/gif' }), 'small.gif', token);
  ok('a GIF whose canvas lies about its frame is refused', lieUp.s === 400, `${lieUp.s} ${JSON.stringify(lieUp.j).slice(0, 100)}`);
  ok('and nothing was written to disk for it', fs.readdirSync(uploadsDir).length === before, `${before} -> ${fs.readdirSync(uploadsDir).length}`);

  // A 186KB, 60-frame, 200x200 animated GIF: every dimension is small, so neither the header guard nor
  // limitInputPixels refuses it. What makes it safe is animated: false plus withoutEnlargement on the
  // resize. Measured with animated: true and no withoutEnlargement: 1,816,748 bytes out, 19,526ms,
  // +107MB RSS, from this file. Through the real route it must be a WebP, fast.
  const animGif = fs.readFileSync(new URL('./fixtures/anim-200x200-60.gif', import.meta.url));
  const animBefore = Date.now();
  const animUp = await upload(new Blob([animGif], { type: 'image/gif' }), 'anim.gif', token);
  const animMs = Date.now() - animBefore;
  ok('a 60-frame animated GIF is accepted', animUp.s === 201, `${animUp.s} ${JSON.stringify(animUp.j).slice(0, 100)}`);
  ok('it comes back as a single-frame webp', /^\/uploads\/img-[a-z0-9-]+\.webp$/.test(animUp.j?.files?.[0]?.url || ''), JSON.stringify(animUp.j?.files?.[0] || {}).slice(0, 120));
  ok('and it takes under 2 seconds, not 19', animMs < 2000, `${animMs}ms`);
  // The two options that make that true must be written down, not inherited from a sharp default.
  const svgSrc = fs.readFileSync(new URL('../server/svg.js', import.meta.url), 'utf8');
  const sharpCalls = svgSrc.split('\n').filter((l) => /sharp\(buf,/.test(l));
  ok('every sharp call on uploaded bytes passes animated: false explicitly', sharpCalls.length >= 2 && sharpCalls.every((l) => l.includes('animated: false')), sharpCalls.join(' | ').slice(0, 160));
  // The label promises "every resize", so the check reads each resize call's own argument list.
  // Counting the phrase in the file also counted occurrences outside a resize, and could pass with
  // two of three calls guarded.
  const resizeArgs = [];
  for (let i = svgSrc.indexOf('.resize('); i !== -1; i = svgSrc.indexOf('.resize(', i + 1)) {
    let depth = 0, j = i + '.resize'.length;
    for (; j < svgSrc.length; j++) {
      if (svgSrc[j] === '(') depth++;
      else if (svgSrc[j] === ')') { depth--; if (depth === 0) break; }
    }
    resizeArgs.push(svgSrc.slice(i, j + 1).replace(/\s+/g, ' '));
  }
  ok('every resize keeps withoutEnlargement: true', resizeArgs.length >= 2 && resizeArgs.every((a) => a.includes('withoutEnlargement: true')), `${resizeArgs.length} resize calls: ${resizeArgs.map((a) => a.slice(0, 60)).join(' | ')}`);

  // Order must not decide the outcome. Before the batch was validated first, [jpeg, heic] wrote the jpeg
  // and left a media row the client never got a URL for, while [heic, jpeg] wrote nothing. The quota is
  // SUM(bytes) with no DELETE, so that orphan permanently ate the seller's upload allowance.
  const beforeMixed = fs.readdirSync(uploadsDir).length;
  const mixedA = await upload(new Blob([png], { type: 'image/png' }), 'a.png', token,
    [{ blob: new Blob([heicBytes], { type: 'image/heic' }), filename: 'b.heic' }]);
  ok('a batch with a HEIC second is refused', mixedA.s === 415, `${mixedA.s} ${JSON.stringify(mixedA.j).slice(0, 90)}`);
  ok('and it wrote nothing: no file for the half that was valid', fs.readdirSync(uploadsDir).length === beforeMixed, `${beforeMixed} -> ${fs.readdirSync(uploadsDir).length}`);
  const mixedB = await upload(new Blob([heicBytes], { type: 'image/heic' }), 'a.heic', token,
    [{ blob: new Blob([png], { type: 'image/png' }), filename: 'b.png' }]);
  ok('a batch with a HEIC first is refused the same way', mixedB.s === 415 && fs.readdirSync(uploadsDir).length === beforeMixed, `${mixedB.s} ${beforeMixed} -> ${fs.readdirSync(uploadsDir).length}`);

  // partsLimit: nine fields plus files used to return 201 with one file missing and no error.
  const manyFields = new FormData();
  for (let i = 0; i < 11; i++) manyFields.append('f' + i, 'x'); // 11 fields + 2 files = 13 parts, over the limit of 12
  manyFields.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
  manyFields.append('file', new Blob([png], { type: 'image/png' }), 'b.png');
  const parts = await fetch(base + '/api/uploads', { method: 'POST', body: manyFields, headers: { Authorization: `Bearer ${token}` } }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => null) }));
  ok('a request over the parts limit is refused, not trimmed in silence', parts.s === 400 && parts.j?.error === 'too many files', `${parts.s} ${JSON.stringify(parts.j).slice(0, 90)}`);

  const good = await upload(new Blob([png], { type: 'image/png' }), '../../etc/passwd.png', token);
  ok('a good image is accepted', good.s === 201, `${good.s} ${JSON.stringify(good.j).slice(0, 120)}`);
  const savedUrl = good.j?.files?.[0]?.url || '';
  ok('the stored name ignores the name the client sent', !/passwd|\.\./.test(savedUrl), savedUrl);
  ok('the stored file is re-encoded to webp (EXIF and payload stripped)', /^\/uploads\/img-[a-z0-9-]+\.webp$/.test(savedUrl), savedUrl);
  ok('the server reports the real content type', good.j?.files?.[0]?.content_type === 'image/webp', String(good.j?.files?.[0]?.content_type));

  // Four files at 6MB each is 24MB, over the 20MB ceiling for one request. The per-file cap alone
  // would have let this through and handed the box 24MB of buffers to decode.
  // Two files of 7MB is 14MB: over the 12MB ceiling for one request, and each file is legal on its own,
  // so this is the ceiling biting rather than the per-file cap.
  const seven = Buffer.concat([png, Buffer.alloc(7 * 1024 * 1024)]);
  const tooMuch = await upload(new Blob([seven], { type: 'image/png' }), 'a.png', token,
    [{ blob: new Blob([seven], { type: 'image/png' }), filename: 'b.png' }]);
  ok('a request carrying 14 MB in total is refused', tooMuch.s === 413 && tooMuch.j?.error === 'request too large', `${tooMuch.s} ${JSON.stringify(tooMuch.j).slice(0, 100)}`);
  ok('the refusal names the per-request ceiling', tooMuch.j?.max_total_bytes === 12 * 1024 * 1024, String(tooMuch.j?.max_total_bytes));

  // Two files per request, because two files at the 10MB cap is exactly the 20MB request ceiling: the
  // old "four files" was a contract that could never be met at the top of the range.
  const five = await upload(new Blob([png], { type: 'image/png' }), '1.png', token,
    [2, 3, 4, 5].map((n) => ({ blob: new Blob([png], { type: 'image/png' }), filename: `${n}.png` })));
  ok('a request with four files is refused, not silently trimmed to two', five.s === 400 && five.j?.error === 'too many files', `${five.s} ${JSON.stringify(five.j).slice(0, 100)}`);
  ok('and it names the limit', five.j?.max_files === 2, String(five.j?.max_files));

  // F6: a data-URL image with EXIF in it. The GPS coordinates of where a phone took the photo are the
  // seller's home more often than not, and they must not survive onto a page anyone can open. This is the
  // door that used to write the decoded buffer to disk untouched.
  const exifJpeg = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#c33' } })
    .withExif({ IFD0: { Copyright: 'GPS 31.04,30.47' } }).jpeg().toBuffer();
  ok('the fixture really carries the marker', exifJpeg.includes(Buffer.from('GPS 31.04,30.47')));
  const withExif = await call('/api/listings', 'POST', { title: 'صورة فيها مكان التصوير', description: 'حالة جيدة', price: 500, category_id: meta.categories[0].id, condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale', images: ['data:image/jpeg;base64,' + exifJpeg.toString('base64')] }, token);
  ok('a listing with a data-URL photo is accepted', withExif.s === 201, `${withExif.s} ${JSON.stringify(withExif.j).slice(0, 100)}`);
  const exifImg = withExif.j?.id ? (await call('/api/listings/' + withExif.j.id)).j?.images?.[0] : null;
  if (exifImg) {
    const bytes = Buffer.from(await (await fetch(base + exifImg)).arrayBuffer());
    ok('the stored photo is re-encoded to webp', (await sharp(bytes).metadata()).format === 'webp', exifImg);
    ok('the EXIF marker is not on disk', !bytes.includes(Buffer.from('GPS 31.04,30.47')));
  } else {
    ok('the listing carries the photo', false, 'no image on the listing');
  }

  // ---- the listing form ----
  const baseListing = { title: 'دراجة هوائية للبيع', description: 'حالة جيدة', price: 1200, category_id: meta.categories[0].id, condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale' };
  const bad = [
    ['a two-letter title', { title: 'اب' }],
    ['a 200-character title', { title: 'ا'.repeat(200) }],
    ['a negative price', { price: -1 }],
    ['a price of 1e10', { price: 1e10 }],
    ['a price that is not a number', { price: 'abc' }],
    ['a category that does not exist', { category_id: 999999 }],
    ['a condition that is not in the list', { condition: 'ممتاز جدا' }],
    ['a governorate that does not exist', { governorate: 'أطلانطس' }],
    ['a listing type that does not exist', { listing_type: 'auction' }],
  ];
  for (const [name, patch] of bad) {
    const r = await call('/api/listings', 'POST', { ...baseListing, ...patch }, token);
    ok(`the server refuses ${name}`, r.s === 400 && Array.isArray(r.j?.fields) && r.j.fields.length > 0, `${r.s} ${JSON.stringify(r.j).slice(0, 100)}`);
  }

  // the description is stored trimmed and capped, not trusted as sent
  const longDesc = 'ط'.repeat(5000);
  const created = await call('/api/listings', 'POST', { ...baseListing, title: '  دراجة هوائية للبيع  ', description: longDesc }, token);
  ok('a valid listing is created', created.s === 201 || created.s === 200, `${created.s} ${JSON.stringify(created.j).slice(0, 120)}`);
  const id = created.j?.id || created.j?.listing_id;
  const detail = await call(`/api/listings/${id}`);
  ok('the title is stored trimmed', detail.j?.title === 'دراجة هوائية للبيع', JSON.stringify(detail.j?.title));
  ok('the description is capped at 4000 characters', String(detail.j?.description || '').length <= 4000, String(detail.j?.description?.length));

  // regression: an image uploaded through POST /api/uploads and then attached to a new listing must
  // survive the publish. It used to be dropped silently, because the create route handed the path to
  // the data-URL decoder, which returns null for anything that is not a data URL.
  const withImage = await call('/api/listings', 'POST', { ...baseListing, title: 'دراجة هوائية مع صورة', images: [savedUrl] }, token);
  const withImageId = withImage.j?.id || withImage.j?.listing_id;
  const withImageDetail = await call(`/api/listings/${withImageId}`);
  ok('a listing published with an uploaded image keeps that image',
    (withImageDetail.j?.images || []).some((i) => i.includes(savedUrl)), JSON.stringify(withImageDetail.j?.images).slice(0, 120));

  // Another seller's upload is refused by name: the media row says who owns the file, and this
  // account does not own this one. (The positive control is above: the owner published with it.)
  const otherPhone = '0108' + String(Date.now()).slice(-7);
  const otherStart = await call('/api/auth/otp/start', 'POST', { phone: otherPhone });
  const otherDone = await call('/api/auth/otp/confirm', 'POST', { phone: otherPhone, code: otherStart.j.demo_code });
  const otherToken = otherDone.j.token;
  const steal = await call('/api/listings', 'POST', { ...baseListing, title: 'دراجة هوائية بصورة غيري', images: [savedUrl] }, otherToken);
  ok("another seller's upload is refused with 403", steal.s === 403 && steal.j?.field === 'images', `${steal.s} ${JSON.stringify(steal.j).slice(0, 100)}`);

  // A name that is not a filename at all is dropped rather than stored, which is the one case the
  // sanitiser still answers in silence. What matters is that it never reaches the database.
  const fakePath = await call('/api/listings', 'POST', { ...baseListing, title: 'دراجة هوائية بصورة مزيفة', images: ['/uploads/../../etc/passwd'] }, token);
  const fakeGet = fakePath.j?.id ? await call(`/api/listings/${fakePath.j.id}`) : { j: null };
  const fakeImages = JSON.stringify(fakeGet.j?.listing?.images ?? fakeGet.j?.images ?? []);
  ok('a traversal path in images is never stored', !fakeImages.includes('passwd'), `${fakePath.s} ${fakeImages.slice(0, 80)}`);

  const missingName = '/uploads/nope-' + Date.now() + '.webp';
  const missingFile = await call('/api/listings', 'POST', { ...baseListing, title: 'دراجة هوائية بصورة ناقصة', images: [missingName] }, token);
  ok('a /uploads path with no file behind it fails the request',
    missingFile.s === 400 && missingFile.j?.field === 'images', `${missingFile.s} ${JSON.stringify(missingFile.j).slice(0, 100)}`);

  // the edit route answers the same way, so a published photo cannot vanish through PUT either
  const editMissing = await call(`/api/listings/${withImageId}`, 'PUT', { ...baseListing, images: [missingName] }, token);
  ok('an edit pointing at a missing upload fails too',
    editMissing.s === 400 && editMissing.j?.field === 'images', `${editMissing.s} ${JSON.stringify(editMissing.j).slice(0, 100)}`);

  // a token that belongs to nobody is not a token
  const forged = await call('/api/listings', 'POST', baseListing, 'not-a-real-token');
  ok('a forged token cannot publish', forged.s === 401 || forged.s === 403, String(forged.s));
} finally {
  try { child.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail === 0 ? 0 : 1);
