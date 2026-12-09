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

export function saveDataUrlImage(dataUrl, uploadsDir) {
  // data:<mime>;base64,<payload>
  const m = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i.exec(dataUrl || ''); // raster only: SVG can carry scripts
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif' : mime.includes('svg') ? 'svg' : 'jpg';
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > 2 * 1024 * 1024) return null; // 2MB cap
  // magic-byte sniffing: the declared mime must match the actual bytes
  const head = buf.subarray(0, 12);
  const isPng = head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const isJpg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isGif = head.length >= 4 && head.toString('ascii', 0, 4) === 'GIF8';
  const isWebp = head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
  const ok = (mime.includes('png') && isPng) || (mime.includes('webp') && isWebp) || (mime.includes('gif') && isGif) || ((mime.includes('jpeg') || mime.includes('jpg')) && isJpg);
  if (!ok) return null;

  // decode limits: reject absurd dimensions (decompression-bomb guard), no full decode needed
  const dim = imageDimensions(buf, { isPng, isJpg, isGif, isWebp });
  if (dim && (dim.w > 4096 || dim.h > 4096 || dim.w * dim.h > 20_000_000)) return null;
  const name = `img-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, name), buf);
  return name;
}

// One validated entry point for image bytes, shared by the data-URL path (web) and the multipart
// path (mobile). Magic bytes decide the type, dimensions are read from the header before any
// decode, and everything that is not a GIF is re-encoded to webp at max 1600px so EXIF (including
// GPS) never reaches disk. The client filename is never used.
export async function saveImageBuffer(buf, uploadsDir) {
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > 2 * 1024 * 1024) return null;
  const head = buf.subarray(0, 12);
  const isPng = head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  const isJpg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const isGif = head.length >= 4 && head.toString('ascii', 0, 4) === 'GIF8';
  const isWebp = head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
  if (!isPng && !isJpg && !isGif && !isWebp) return null;
  const dim = imageDimensions(buf, { isPng, isJpg, isGif, isWebp });
  if (dim && (dim.w > 4096 || dim.h > 4096 || dim.w * dim.h > 20_000_000)) return null;
  let out = buf, ext = isPng ? 'png' : isWebp ? 'webp' : isGif ? 'gif' : 'jpg', contentType = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
  if (!isGif) {
    try {
      const img = sharp(buf, { failOn: 'error' }).rotate();
      const meta = await img.metadata();
      const resized = await img.resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
      out = resized; ext = 'webp'; contentType = 'image/webp';
      const after = await sharp(resized).metadata();
      const name = `img-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.webp`;
      fs.writeFileSync(path.join(uploadsDir, name), out);
      return { name, width: after.width || meta.width, height: after.height || meta.height, bytes: out.length, contentType };
    } catch { return null; }
  }
  const name = `img-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, name), out);
  return { name, width: dim?.w || 0, height: dim?.h || 0, bytes: out.length, contentType };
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
  if (buf.length < 16 || buf.length > 2 * 1024 * 1024) return null;
  try {
    const img = sharp(buf, { limitInputPixels: 20_000_000, failOn: 'error', animated: false });
    const meta = await img.metadata();
    const fmt = meta.format; // detected from the bytes, not from the declared mime
    if (!['png', 'jpeg', 'webp', 'gif'].includes(fmt)) return null;
    if (!meta.width || !meta.height || meta.width > 8000 || meta.height > 8000) return null;
    let pipe = img.rotate().resize({ width: SANITIZE_MAX_SIDE, height: SANITIZE_MAX_SIDE, fit: 'inside', withoutEnlargement: true });
    let out, mime;
    if (fmt === 'jpeg') { out = await pipe.jpeg({ quality: 84, mozjpeg: true }).toBuffer(); mime = 'image/jpeg'; }
    else if (fmt === 'webp') { out = await pipe.webp({ quality: 84 }).toBuffer(); mime = 'image/webp'; }
    else { out = await pipe.png({ compressionLevel: 9 }).toBuffer(); mime = 'image/png'; } // png + gif(first frame)
    return `data:${mime};base64,${out.toString('base64')}`;
  } catch { return null; }
}

// Sanitize a list: existing /uploads/... paths pass through untouched (validated elsewhere).
// Returns { images, rateLimited }.
export async function sanitizeImageList(list, userId, limit = 8) {
  const items = (Array.isArray(list) ? list : []).slice(0, limit);
  const fresh = items.filter(x => typeof x === 'string' && !x.startsWith('/uploads/')).length;
  if (fresh && !uploadRateOk(userId, fresh)) return { images: [], rateLimited: true };
  const images = [];
  for (const x of items) {
    if (typeof x === 'string' && x.startsWith('/uploads/')) images.push(x);
    else { const c = await sanitizeDataUrl(x); if (c) images.push(c); }
  }
  return { images, rateLimited: false };
}
