// Every number the app and the server write comes from web/src/format.js now.
//
// The change this test guards is supposed to be invisible: the same price, the
// same date, the same "5 min ago", byte for byte. So the old hand-written code
// is frozen in this file (LEGACY_*) exactly as it stood in web/src/api.js and
// the nine server call sites, and the new formatter is run against it over a
// matrix of values in both languages. Anything the new code gets wrong shows
// up as a diff against the code it replaced, not against my opinion of what a
// price should look like.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { n, price, date, ago, localeFor, DIGITS, AR_LOCALE, EN_LOCALE } from '../web/src/format.js';
import { num, egp } from '../server/format.js';

const ROOT = path.resolve(import.meta.dirname, '..');

// ---------------------------------------------------------------- legacy copy
// Verbatim from web/src/api.js before this change (formatPrice + timeAgo).
function legacyPrice(p, lang) {
  const en = lang === 'en';
  if (!p || Number(p) === 0) return en ? 'Price on agreement' : 'السعر عند الاتفاق';
  return en ? `EGP ${Number(p).toLocaleString('en-US')}` : `${Number(p).toLocaleString('ar-EG-u-nu-latn')} ج.م`;
}

function legacyAgo(iso, lang, nowMs) {
  if (!iso) return '';
  const en = lang === 'en';
  const t = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  const s = (nowMs - t.getTime()) / 1000;
  if (s < 60) return en ? 'now' : 'دلوقتي';
  if (s < 3600) { const n = Math.floor(s / 60); return en ? `${n} min ago` : `من ${n} دقيقة`; }
  if (s < 86400) { const n = Math.floor(s / 3600); return en ? `${n} h ago` : `من ${n} ساعة`; }
  if (s < 86400 * 30) { const n = Math.floor(s / 86400); return en ? `${n} d ago` : `من ${n} يوم`; }
  return t.toLocaleDateString(en ? 'en-US' : 'ar-EG-u-nu-latn');
}

// Verbatim from the server's notification lines: price.toLocaleString('ar-EG-u-nu-latn') + ' ج.م'
function legacyServerPrice(p) { return `${Number(p).toLocaleString('ar-EG-u-nu-latn')} ج.م`; }

const PRICES = [0, 1, 7, 500, 3400, 8500, 12500, 999999, 1000000, 1234.5, 0.5,
  '2500', '8500.75', null, undefined, ''];
const NOW = Date.parse('2026-12-10T12:00:00Z');
const AGES = ['2026-12-10T12:00:00Z', '2026-12-10T11:59:30Z', '2026-12-10T11:59:00Z',
  '2026-12-10T11:58:30Z', '2026-12-10T11:00:01Z', '2026-12-10T11:00:00Z',
  '2026-12-10T10:00:00Z', '2026-12-10T12:00:01Z', '2026-12-09T12:00:01Z',
  '2026-12-09T12:00:00Z', '2026-11-11T12:00:00Z', '2026-11-10T12:00:00Z',
  '2025-01-02T03:04:05Z', '2026-12-10 09:00:00', null, ''];

test('a price reads exactly as it did before, in both languages', () => {
  let checked = 0;
  for (const p of PRICES) {
    for (const lang of ['ar', 'en']) {
      // price() is what api.js's formatPrice returns, with the language passed in
      assert.equal(price(p, lang), legacyPrice(p, lang), `price ${JSON.stringify(p)} in ${lang}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 30, `expected the matrix to cover both languages, ran ${checked}`);
});

test('the server writes a price exactly as it did before, and as the app does', () => {
  for (const p of [1, 500, 3400, 8500, 12500, 999999, 1234.5, '2500']) {
    assert.equal(egp(p), legacyServerPrice(p), `server price ${p}`);
    // the same number, from the app side: the two cannot drift
    assert.equal(egp(p), `${n(p, 'ar')} ج.م`, `app and server agree on ${p}`);
  }
});

test('the server and the app agree on "no price" and on negative amounts', () => {
  // A listing with no price is a designed state in a used-goods marketplace, not an edge case:
  // the card says "السعر عند الاتفاق" and a notification must say exactly the same thing.
  for (const p of [null, undefined, '', 0, '0']) {
    assert.equal(egp(p), 'السعر عند الاتفاق', `server price ${JSON.stringify(p)}`);
    assert.equal(price(p, 'ar'), 'السعر عند الاتفاق', `app price ${JSON.stringify(p)}`);
  }
  // Negative amounts are not a product state today, but a refund or an adjustment path would make
  // them one. Pinned now so the first person to add it inherits the shape instead of choosing it.
  for (const p of [-1, -500, -1234.5]) {
    assert.equal(price(p, 'ar'), legacyPrice(p, 'ar'), `app price ${p}`);
    assert.equal(price(p, 'en'), legacyPrice(p, 'en'), `app price ${p} in en`);
    assert.equal(egp(p), `${n(p, 'ar')} ج.م`, `server price ${p}`);
  }
});

test('a notification that used the English locale for its digits still reads the same', () => {
  // server/index.js:1621 formatted the old and new price with toLocaleString('en').
  for (const p of [3400, 12500, 999999]) {
    assert.equal(num(p, 'en'), Number(p).toLocaleString('en'), `drop notice ${p}`);
  }
});

test('"time ago" reads exactly as it did before, at every boundary', () => {
  let checked = 0;
  for (const iso of AGES) {
    for (const lang of ['ar', 'en']) {
      assert.equal(ago(iso, lang, NOW), legacyAgo(iso, lang, NOW), `ago ${JSON.stringify(iso)} in ${lang}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 30, `expected the matrix to cover both languages, ran ${checked}`);
});

test('a date older than a month still prints as a date, in the reader\'s locale', () => {
  assert.equal(ago('2025-01-02T03:04:05Z', 'ar', NOW), new Date('2025-01-02T03:04:05Z').toLocaleDateString('ar-EG-u-nu-latn'));
  assert.equal(ago('2025-01-02T03:04:05Z', 'en', NOW), new Date('2025-01-02T03:04:05Z').toLocaleDateString('en-US'));
  assert.equal(date('2026-12-10 09:00:00', 'ar'), new Date('2026-12-10T09:00:00Z').toLocaleDateString('ar-EG-u-nu-latn'));
});

test('the digits are one setting, and every path reads it', () => {
  // Changing DIGITS must move every number at once, or it is not one setting.
  assert.equal(DIGITS, 'latn', 'Arabic currently shows Latin digits');
  assert.equal(AR_LOCALE, 'ar-EG-u-nu-latn');
  assert.equal(EN_LOCALE, 'en-US');
  assert.equal(localeFor('ar'), AR_LOCALE);
  assert.equal(localeFor('en'), EN_LOCALE);
  assert.equal(localeFor(undefined), AR_LOCALE, 'anything that is not "en" is Arabic');
  assert.equal(n(1234, 'ar'), (1234).toLocaleString(AR_LOCALE));
  assert.equal(n(1234, 'en'), (1234).toLocaleString(EN_LOCALE));
  assert.equal(egp(8500), `${(8500).toLocaleString(AR_LOCALE)} ج.م`);
  // and the alternative is real: the same number in Arabic-Indic digits
  assert.equal((1234).toLocaleString('ar-EG-u-nu-arab'), '١٬٢٣٤');
});

test('no hand-written locale is left anywhere in the app or the server', () => {
  // The proof that all eleven call sites moved: a locale string in these files
  // means someone formatted a number outside the one place that decides digits.
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(js|jsx|mjs|cjs)$/.test(e.name)) files.push(full);
    }
  };
  walk(path.join(ROOT, 'web', 'src'));
  walk(path.join(ROOT, 'server'));
  assert.ok(files.length > 20, `expected to scan the real source tree, scanned ${files.length} files`);

  const offenders = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f);
    if (rel === path.join('web', 'src', 'format.js')) continue;
    const src = fs.readFileSync(f, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (/toLocale(String|DateString|TimeString)\s*\(/.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(offenders, [], 'number formatting outside web/src/format.js');
});

test('the app\'s own price and time helpers are one-line delegations, nothing more', () => {
  // The screen shows what api.js's formatPrice/timeAgo return, so those two must
  // delegate. This catches a hand-rolled format that dodges the locale scan above.
  const src = fs.readFileSync(path.join(ROOT, 'web', 'src', 'api.js'), 'utf8');
  const flat = (s) => s.replace(/\s+/g, ' ').trim();
  const body = (name, next) => flat(src.slice(src.indexOf(`export function ${name}`), src.indexOf(`export function ${next}`)));
  assert.equal(body('formatPrice', 'timeAgo'), 'export function formatPrice(p) { return price(p, getLang()); }');
  assert.ok(body('timeAgo', 'isOnline').startsWith('export function timeAgo(iso) { return ago(iso, getLang()); }'),
    body('timeAgo', 'isOnline'));
});
