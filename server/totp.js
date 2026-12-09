// Time-based one-time passwords (RFC 6238), no dependency: HMAC-SHA1, 30-second steps, 6 digits.
// The same codes Google Authenticator and 1Password show, so an admin is not locked into an app.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // base32, no padding
const STEP_SECONDS = 30;
const DIGITS = 6;

export function generateSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

export function codeFor(secret, step = stepAt()) {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(step / 2 ** 32), 0);
  buf.writeUInt32BE(step % 2 ** 32, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const num = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(num % 10 ** DIGITS).padStart(DIGITS, '0');
}

// Accepts the current step and one on either side (clock drift, and a slow human). A code is never
// accepted twice: the caller stores the step it matched and passes it back as lastStep.
export function verify(secret, code, { at = Date.now(), lastStep = 0, window = 1 } = {}) {
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length !== DIGITS || !secret) return { ok: false };
  const now = stepAt(at);
  const drifts = [0];
  for (let i = 1; i <= Math.max(0, Number(window) || 0); i++) drifts.push(-i, i);
  for (const drift of drifts) {
    const step = now + drift;
    if (step <= Number(lastStep || 0)) continue;
    if (codeFor(secret, step) === clean) return { ok: true, step };
  }
  return { ok: false };
}

export const otpauthUrl = (secret, account, issuer = 'سوق المستعمل') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
