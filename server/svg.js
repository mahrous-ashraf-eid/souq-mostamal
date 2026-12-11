// Placeholder demo images: one SVG per listing image, watermarked as demo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

const PALETTES = [
  ['#0b2545', '#2f4f7f'], ['#1c2430', '#4a5568'], ['#14304f', '#3b6aa0'],
  ['#27323f', '#5d6b7e'], ['#0f2b3a', '#3d6b7d'], ['#2a2f45', '#5a6390'],
  ['#1f3b4d', '#4f7a91'], ['#2b3340', '#6b7686'],
];

export async function saveDataUrlImage(dataUrl, uploadsDir) {
  // Nothing we store is the file we were given. This used to write the decoded buffer to disk as-is, so
  // the EXIF in a phone JPEG, including the GPS of where the seller took the photo, survived onto a page
  // anyone can open. It now goes through saveImageBuffer: same sniff, same decode limit, same re-encode.
  //
  // Callers: this is async, so it must never be called from inside a synchronous db.transaction. The
  // listing route re-encodes every image BEFORE the transaction opens for exactly that reason.
  const m = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i.exec(dataUrl || ''); // raster only: SVG can carry scripts
  if (!m) return null;
  const saved = await saveImageBuffer(Buffer.from(m[3], 'base64'), uploadsDir);
  return saved ? saved.name : null;
}

// One validated entry point for image bytes, shared by the data-URL path (web) and the multipart
// path (mobile). Magic bytes decide the type, dimensions are read from the header before any
// decode, and everything that is not a GIF is re-encoded to webp at max 1600px so EXIF (including
// GPS) never reaches disk. The client filename is never used.
export async function encodeImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > UPLOAD_MAX_BYTES) return null;
  const kind = sniffImage(buf);
  if (!kind) return null;
  const dim = imageDimensions(buf, { isPng: kind === 'png', isJpg: kind === 'jpeg', isGif: kind === 'gif', isWebp: kind === 'webp' });
  if (!dim) return null;
  if (dim.w > DECODE_MAX_SIDE || dim.h > DECODE_MAX_SIDE || dim.w * dim.h > DECODE_MAX_PIXELS) return null;
  try {
    const made = await withSharpSlot(async () => {
      const img = sharp(buf, { failOn: 'error', limitInputPixels: DECODE_MAX_PIXELS, animated: false });
      const webp = await img.rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 }).toBuffer();
      // The size we report is the size of the file we are about to write, measured on that file.
      // It used to be arithmetic on the SOURCE metadata (`Math.min(meta.width, 1600)`), which is a
      // promise about the resize, not evidence about the output: with the resize set to 800 the API
      // still answered 1600x1200, and no test could see it because the test read the same arithmetic.
      // It also ignored rotate(), so an EXIF-rotated photo reported its pre-rotation width and height.
      const out = await sharp(webp).metadata();
      return { webp, width: out.width, height: out.height };
    });
    if (!made.width || !made.height) return null;
    return { bytes: made.webp, width: made.width, height: made.height, contentType: 'image/webp' };
  } catch (e) { if (isBusyError(e)) throw e; return null; }
}

// Write an already-encoded image. Separate from the encode so a batch can be validated in full before
// anything touches the disk: the old single step wrote file 1, then refused file 2, leaving an orphan
// the client never got a URL for and that ate the seller's quota forever.
export function writeEncodedImage(enc, uploadsDir) {
  const name = `img-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.webp`;
  fs.writeFileSync(path.join(uploadsDir, name), enc.bytes);
  return { name, width: enc.width, height: enc.height, bytes: enc.bytes.length, contentType: enc.contentType };
}

export async function saveImageBuffer(buf, uploadsDir) {
  // Composition of the two steps, for callers that handle one file at a time.
  const enc = await encodeImageBuffer(buf);
  return enc ? writeEncodedImage(enc, uploadsDir) : null;
}

export function placeholderSvg(title, categoryIcon, seedIdx = 0) {
  const [c1, c2] = PALETTES[seedIdx % PALETTES.length];
  const safeTitle = String(title).slice(0, 40).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
  </linearGradient></defs>
  <rect width="800" height="600" fill="url(#g)"/>
  <circle cx="400" cy="260" r="120" fill="rgba(255,255,255,0.18)"/>
  <text x="400" y="300" font-size="110" text-anchor="middle">${categoryIcon}</text>
  <text x="400" y="470" font-size="34" font-family="Tahoma,Arial" fill="#fff" text-anchor="middle" font-weight="bold">${safeTitle}</text>
  <text x="400" y="560" font-size="22" font-family="Arial" fill="rgba(255,255,255,0.85)" text-anchor="middle">صورة تجريبية · DEMO IMAGE</text>
</svg>`;
}

export function writePlaceholder(uploadsDir, title, icon, seedIdx) {
  const name = `seed-${crypto.randomBytes(5).toString('hex')}-${seedIdx}.svg`;
  fs.writeFileSync(path.join(uploadsDir, name), placeholderSvg(title, icon, seedIdx));
  return name;
}

// Read pixel dimensions from headers only (no decode). Returns {w,h} or null when unknown.
export function imageDimensions(buf, kind) {
  try {
    if (kind?.isPng || (buf[0] === 0x89 && buf[1] === 0x50)) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (kind?.isGif || buf.toString('ascii', 0, 3) === 'GIF') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (kind?.isWebp || buf.toString('ascii', 0, 4) === 'RIFF') {
      const fmt = buf.toString('ascii', 12, 16);
      if (fmt === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (fmt === 'VP8L') { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
      if (fmt === 'VP8X') return { w: (buf.readUIntLE(24, 3)) + 1, h: (buf.readUIntLE(27, 3)) + 1 };
      return null;
    }
    if (kind?.isJpg || (buf[0] === 0xff && buf[1] === 0xd8)) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) };
        }
        const len = buf.readUInt16BE(off + 2);
        off += 2 + len;
      }
    }
  } catch { /* fall through */ }
  return null;
}


// The sniff runs on the bytes, never on a declared type, and it runs before sharp: the native parser
// must not be the first thing that reads attacker-controlled bytes. The data-URL door used to let
// `data:image/png` with HEIC bytes through the regex and hand the container straight to sharp.
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// HEIC is what an iPhone camera produces by default, and this server cannot decode it: sharp's prebuilt
// libvips reads the HEIF container but has no HEVC decoder (measured: "Support for this compression
// format has not been built in"). Building one means LGPL, HEVC patent exposure and a sharp build per
// deploy, so the answer is a refusal the client can act on rather than a generic "invalid image".
export function isHeifContainer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp';
}

// One decode limit for every door: pixels, and the longest side. Both paths used to disagree
// (20 million here, sharp's 268 million default there), which is the same class of bug as the byte cap.
export const DECODE_MAX_PIXELS = 20_000_000;
export const DECODE_MAX_SIDE = 8000;

// Two conversions at a time. sharp's work is synchronous inside libvips, so ten uploads at once is ten
// decodes holding their buffers: the byte cap alone does not bound memory, this does.
const SHARP_SLOTS = 2;
// A slot bounds how many conversions run at once. It does NOT bound memory: a queued request keeps its
// whole body, so peak RSS grows about 20MB per waiting request. Measured on 1 vCPU / 2GB: 2 concurrent
// +105MB, 6 +219MB, 12 +334MB. This cap is what turns that line into a number we can state: at most
// SHARP_SLOTS running plus MAX_SHARP_QUEUE waiting, then a 503 the client can retry. The door in
// index.js refuses at 16 in flight, so this queue should never fill; it is the second line.
export const MAX_SHARP_QUEUE = 14;
let sharpFree = SHARP_SLOTS;
const sharpQueue = [];
const busyError = () => Object.assign(new Error('upload busy'), { code: 'UPLOAD_BUSY' });
export const isBusyError = (e) => !!e && /** @type {any} */ (e).code === 'UPLOAD_BUSY';
async function withSharpSlot(fn) {
  if (sharpFree > 0) sharpFree--;
  else if (sharpQueue.length >= MAX_SHARP_QUEUE) throw busyError();
  else await new Promise((r) => sharpQueue.push(r));
  try { return await fn(); } finally { const next = sharpQueue.shift(); if (next) next(); else sharpFree++; }
}

// One cap for every upload path. 10MB covers a photo straight off a phone: the iPhone JPEGs measured
// for this change run 2-5MB, and the 2MB cap that preceded it was refusing the ordinary case with a 413.
// The real guard against a decompression bomb is the decode limit below, not the byte cap.
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
// Ceiling for one multipart request. With two files allowed, the product of the caps (20MB) would be a
// number that can never be exceeded, so it would protect nothing: 12MB is a real ceiling that lets one
// 10MB photo through and refuses two large ones together.
export const MAX_UPLOAD_TOTAL_BYTES = 12 * 1024 * 1024;
// The data-URL door sends base64 inside JSON, so its body limit has to be above 4/3 of a 10MB file.
// 15mb leaves room for the rest of the listing body; the raw ceiling it implies is ~11.2MB decoded.
export const MAX_JSON_BODY_BYTES = 15 * 1024 * 1024;

// libvips keeps a cache of decoded images and operations; on a 2GB box that cache is the difference
// between memory coming back after a burst and the process sitting at its peak forever (measured: RSS
// stayed at +386MB after the burst drained). Off, and one thread, because the host has one core.
sharp.cache(false);
sharp.concurrency(1);

// ---- Upload hardening (M68) ----
// Every user image is fully decoded and re-encoded by sharp: this drops EXIF/GPS/ICC/comment
// chunks, trailing bytes and polyglot payloads (a file that is "also" a script/zip), applies the
// EXIF orientation, caps the size, and flattens animation. Output is always a fresh raster.
const SANITIZE_MAX_SIDE = 1600;
const UPLOAD_WINDOW_MS = 10 * 60 * 1000;
const UPLOAD_MAX_PER_WINDOW = 40; // images per user per 10 minutes
const uploadHits = new Map();

export function uploadRateOk(userId, n = 1) {
  const now = Date.now();
  const arr = (uploadHits.get(userId) || []).filter(t => now - t < UPLOAD_WINDOW_MS);
  if (arr.length + n > UPLOAD_MAX_PER_WINDOW) { uploadHits.set(userId, arr); return false; }
  for (let i = 0; i < n; i++) arr.push(now);
  uploadHits.set(userId, arr);
  return true;
}
export function _resetUploadRate() { uploadHits.clear(); }

// data URL in -> clean data URL out (or null when the file is not a safe image)
export async function sanitizeDataUrl(dataUrl) {
  const m = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!m) return null;
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length < 16 || buf.length > UPLOAD_MAX_BYTES) return null;
  if (!sniffImage(buf)) return null; // before sharp: the declared mime proves nothing
  try {
    // the whole conversion sits in the slot, metadata included: this door had none at all, so six
    // concurrent data-URL uploads ran six decodes (measured +299MB) while the multipart door was capped
    return await withSharpSlot(async () => {
      const img = sharp(buf, { limitInputPixels: DECODE_MAX_PIXELS, failOn: 'error', animated: false });
      const meta = await img.metadata();
      const fmt = meta.format; // detected from the bytes, not from the declared mime
      if (!['png', 'jpeg', 'webp', 'gif'].includes(fmt)) return null;
      if (!meta.width || !meta.height || meta.width > DECODE_MAX_SIDE || meta.height > DECODE_MAX_SIDE || meta.width * meta.height > DECODE_MAX_PIXELS) return null;
      // same two guards as saveImageBuffer: animated: false on the sharp call, withoutEnlargement here
      let pipe = img.rotate().resize({ width: SANITIZE_MAX_SIDE, height: SANITIZE_MAX_SIDE, fit: 'inside', withoutEnlargement: true });
      let out, mime;
      if (fmt === 'jpeg') { out = await pipe.jpeg({ quality: 84, mozjpeg: true }).toBuffer(); mime = 'image/jpeg'; }
      else if (fmt === 'webp') { out = await pipe.webp({ quality: 84 }).toBuffer(); mime = 'image/webp'; }
      else { out = await pipe.png({ compressionLevel: 9 }).toBuffer(); mime = 'image/png'; } // png + gif(first frame)
      return `data:${mime};base64,${out.toString('base64')}`;
    });
  } catch (e) { if (isBusyError(e)) throw e; return null; }
}

// Sanitize a list: existing /uploads/... paths pass through untouched (validated elsewhere).
// Returns { images, rateLimited }.
// Every image list a client sends passes through here, so this is where a re-used upload is judged:
// a path that is not this account's file, does not exist, or is not an image type is refused here and
// nowhere else. `checkPath` is injected (media.checkUploadedImagePath) so this file stays free of the
// database; without it a path is refused rather than waved through, so a caller that forgets it fails
// closed instead of open.
export async function sanitizeImageList(list, userId, { limit = 8, checkPath = null } = {}) {
  const items = (Array.isArray(list) ? list : []).slice(0, limit);
  const fresh = items.filter(x => typeof x === 'string' && !x.startsWith('/uploads/')).length;
  if (fresh && !uploadRateOk(userId, fresh)) return { images: [], rateLimited: true };
  const images = [];
  for (const x of items) {
    if (typeof x === 'string' && x.startsWith('/uploads/')) {
      if (!checkPath) return { images: [], rateLimited: false, error: { status: 400, body: { error: 'image path not accepted here', field: 'images' } } };
      const checked = checkPath(x);
      if (checked.error) return { images: [], rateLimited: false, error: checked.error };
      images.push(x);
    } else {
      const c = await sanitizeDataUrl(x);
      if (c) images.push(c);
    }
  }
  return { images, rateLimited: false, error: null };
}
