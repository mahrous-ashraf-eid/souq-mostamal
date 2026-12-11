// The image doors, tested at the function that guards them rather than through a screen.
//
// Three doors take bytes: the multipart route, the data-URL route the web client uses, and the chat
// message. What they share is server/svg.js, so this file attacks that directly: a declared mime that
// lies about the bytes, a format sharp can parse but the allowlist must refuse, a GIF that used to be
// written to disk verbatim, and six conversions at once.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  sniffImage, saveImageBuffer, sanitizeDataUrl, isHeifContainer, imageDimensions,
  UPLOAD_MAX_BYTES, MAX_UPLOAD_TOTAL_BYTES, DECODE_MAX_PIXELS,
} from '../server/svg.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-guards-'));

// An ISO base media file that announces itself as HEIC. It does not need to be a valid photo: the
// point is that its first bytes are the container sharp would start parsing.
const heicBytes = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypheic'), Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from('mif1heic'), Buffer.alloc(64, 0x41),
]);

const realPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).png().toBuffer();
ok('a PNG is sniffed as png', sniffImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).png().toBuffer()) === 'png');
ok('a JPEG is sniffed as jpeg', sniffImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).jpeg().toBuffer()) === 'jpeg');
ok('a GIF is sniffed as gif', sniffImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).gif().toBuffer()) === 'gif');
ok('a WebP is sniffed as webp', sniffImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).webp().toBuffer()) === 'webp');
ok('HEIC bytes are not in the allowlist', sniffImage(heicBytes) === null, String(sniffImage(heicBytes)));
ok('HEIC bytes are recognised as a HEIF container', isHeifContainer(heicBytes) === true);
ok('a PNG is not mistaken for HEIC', isHeifContainer(realPng) === false);
ok('a TIFF sharp could parse is not in the allowlist', sniffImage(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).tiff().toBuffer()) === null);

// The data-URL door: the declared mime is a claim, not evidence. Before this check the regex accepted
// `image/png` and sharp parsed whatever container followed it.
const asPng = 'data:image/png;base64,' + heicBytes.toString('base64');
ok('a data URL declaring image/png over HEIC bytes is refused', (await sanitizeDataUrl(asPng)) === null);
const tiffAsPng = 'data:image/png;base64,' + (await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).tiff().toBuffer()).toString('base64');
ok('a data URL declaring image/png over TIFF bytes is refused', (await sanitizeDataUrl(tiffAsPng)) === null);
ok('a data URL that really is a PNG still passes', (await sanitizeDataUrl('data:image/png;base64,' + realPng.toString('base64')))?.startsWith('data:image/png;base64,') === true);

// A WebP whose chunk type the header parser does not know: the parser returns nothing, and nothing
// must mean "refuse", not "skip the bomb guard and ask sharp anyway".
const unknownChunk = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8Z'), Buffer.alloc(64, 7)]);
ok('a WebP with an unknown chunk fails the dimension parse', (await import('../server/svg.js')).imageDimensions(unknownChunk, { isWebp: true }) === null);
ok('and it is refused rather than passed to sharp unguarded', (await saveImageBuffer(unknownChunk, dir)) === null);

// GIF used to be written to disk byte-for-byte. It is re-encoded now, so nothing we store is a
// payload that only the response headers stand in front of.
const gif = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#f80' } }).gif().toBuffer();
const savedGif = await saveImageBuffer(gif, dir);
ok('a GIF is stored as a webp, not verbatim', savedGif?.contentType === 'image/webp' && /\.webp$/.test(savedGif?.name || ''), JSON.stringify(savedGif));
ok('the stored GIF bytes really are webp', savedGif && (await sharp(fs.readFileSync(path.join(dir, savedGif.name))).metadata()).format === 'webp');

// The GIF that lies about its own size. The logical screen descriptor says 1x1, the frame descriptor
// says 6000x6000: the header guard reads 1x1 and waves it through, so the only thing standing between
// this file and a 36-megapixel allocation is limitInputPixels on the sharp call.
const bigGif = await sharp({ create: { width: 6000, height: 6000, channels: 3, background: '#3a7' } }).gif().toBuffer();
const lying = Buffer.from(bigGif);
lying.writeUInt16LE(1, 6); lying.writeUInt16LE(1, 8);
const lyingDim = imageDimensions(lying, { isGif: true });
ok('the lying GIF reads as 1x1 to the header parser', lyingDim?.w === 1 && lyingDim?.h === 1, JSON.stringify(lyingDim));
ok('and the header guard therefore does not catch it (it is not the boundary)', lyingDim.w * lyingDim.h < DECODE_MAX_PIXELS);
ok('it is refused anyway, by the decode limit', (await saveImageBuffer(lying, dir)) === null);
// The reverse lie: a 1x1 frame inside a 6000x6000 canvas. The header guard refuses this one, and that
// is the safe direction to be wrong in.
const bigCanvas = Buffer.from(await sharp({ create: { width: 1, height: 1, channels: 3, background: '#3a7' } }).gif().toBuffer());
bigCanvas.writeUInt16LE(6000, 6); bigCanvas.writeUInt16LE(6000, 8);
ok('a 1x1 image declaring a 6000x6000 canvas is refused by the header guard', (await saveImageBuffer(bigCanvas, dir)) === null);

// The server must parse. A stray await inside a synchronous db.transaction does not throw at runtime,
// it stops the whole file from loading, and every script in the suite then reports zero assertions
// instead of a failure. This is the assertion that turns that into one red line with a reason.
const parse = (f) => { try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); return true; } catch (e) { return String(e.stderr || e.message).slice(0, 200); } };
ok('server/index.js parses', parse(new URL('../server/index.js', import.meta.url).pathname) === true, String(parse(new URL('../server/index.js', import.meta.url).pathname)));
ok('server/svg.js parses', parse(new URL('../server/svg.js', import.meta.url).pathname) === true, String(parse(new URL('../server/svg.js', import.meta.url).pathname)));

// Six at once: the semaphore is two slots, so five of these wait. What is asserted here is that
// concurrency does not corrupt or drop a file; the slot count itself is not observable from outside.
const many = await Promise.all(Array.from({ length: 6 }, () => saveImageBuffer(realPng, dir)));
ok('six concurrent conversions all produce a stored webp', many.every((r) => r && r.contentType === 'image/webp' && fs.existsSync(path.join(dir, r.name))), JSON.stringify(many.map((r) => r?.name)));

// The numbers the whole path shares, tested by making the call instead of reading the constant.
// QA was right: comparing a constant to itself proves the constant, not the guard.
// ...and the shipped number itself, once. The two assertions below pad to the constant they import, so
// they move with it: raising UPLOAD_MAX_BYTES by one byte leaves both green (measured - that bite did not
// fire). They prove the limit is enforced at the boundary; only this line pins the limit we promised.
// Two assertions, two questions: "is it 10 MB" and "does the boundary sit exactly there".
ok('the upload cap is the 10 MB the status document promises', UPLOAD_MAX_BYTES === 10 * 1024 * 1024, `UPLOAD_MAX_BYTES=${UPLOAD_MAX_BYTES}`);
const paddedTo = (n) => Buffer.concat([realPng, Buffer.alloc(n - realPng.length)]);
const atCap = await saveImageBuffer(paddedTo(UPLOAD_MAX_BYTES), dir);
ok(`a real PNG padded to exactly the cap is stored (cap ${UPLOAD_MAX_BYTES} bytes)`,
  atCap !== null && atCap.contentType === 'image/webp', JSON.stringify(atCap));
ok(`the same PNG one byte over the cap is refused (cap ${UPLOAD_MAX_BYTES} bytes)`,
  (await saveImageBuffer(paddedTo(UPLOAD_MAX_BYTES + 1), dir)) === null, `cap ${UPLOAD_MAX_BYTES}`);
// A real 4500x4500 image is 20,250,000 pixels: over the 20,000,000 decode limit, under the 8000 side
// limit, so only the pixel guard can refuse it.
const overPixels = await sharp({ create: { width: 4500, height: 4500, channels: 3, background: '#246' } }).png().toBuffer();
ok(`a real ${4500 * 4500}-pixel image is refused by the ${DECODE_MAX_PIXELS}-pixel decode limit`,
  (await saveImageBuffer(overPixels, dir)) === null, `${overPixels.length} bytes`);
// The per-request total is enforced in readMultipart, inside server/index.js, and this file has no
// HTTP server: the label says what is actually checked - the constant, and that the reader uses it.
const routeSrc = fs.readFileSync(new URL('../server/index.js', import.meta.url).pathname, 'utf8');
ok(`the multipart reader refuses a request over MAX_UPLOAD_TOTAL_BYTES (${MAX_UPLOAD_TOTAL_BYTES} bytes): constant and use`,
  MAX_UPLOAD_TOTAL_BYTES === 12 * 1024 * 1024 && /total > MAX_UPLOAD_TOTAL_BYTES/.test(routeSrc) && /totalBytes > MAX_UPLOAD_TOTAL_BYTES/.test(routeSrc),
  String(MAX_UPLOAD_TOTAL_BYTES));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
if (fail) process.exit(1);
