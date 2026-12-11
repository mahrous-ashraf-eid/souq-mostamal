// How the app writes numbers, prices, dates and "time ago" — in one place.
//
// The one decision here is DIGITS: 'latn' writes 1 2 3, 'arab' writes ١ ٢ ٣.
// Every number the app and the server show goes through this file, so that
// decision is one line instead of forty-five hand-written formats.
//
// Nothing in here imports React or touches the DOM: the server imports this
// same file (see server/format.js) so a price in a notification and a price on
// a card cannot drift apart.

export const DIGITS = 'latn';

export const AR_LOCALE = `ar-EG-u-nu-${DIGITS}`;
export const EN_LOCALE = 'en-US';

export function localeFor(lang) { return lang === 'en' ? EN_LOCALE : AR_LOCALE; }

// A number as the reader writes it: 8500 -> "8,500" ("٨٬٥٠٠" with DIGITS = 'arab').
export function n(value, lang, options) { return Number(value).toLocaleString(localeFor(lang), options); }

// The database stores "2026-12-10 08:00:00" in UTC with no zone marker on it.
export function toDate(value) {
  if (value instanceof Date) return value;
  return new Date(String(value).replace(' ', 'T') + (String(value).includes('Z') ? '' : 'Z'));
}

// A price as a person reads it: 8500 -> "8,500 ج.م", or "Price on agreement" when
// there is no number to show.
export function price(value, lang) {
  if (!value || Number(value) === 0) return lang === 'en' ? 'Price on agreement' : 'السعر عند الاتفاق';
  return lang === 'en' ? `EGP ${n(value, lang)}` : `${n(value, lang)} ج.م`;
}

// A calendar date, same digits rule.
export function date(value, lang, options) { return toDate(value).toLocaleDateString(localeFor(lang), options); }

// "now", "5 min ago" … and the date itself once it is older than a month.
export function ago(iso, lang, now = Date.now()) {
  if (!iso) return '';
  const en = lang === 'en';
  const t = toDate(iso);
  const s = (now - t.getTime()) / 1000;
  if (s < 60) return en ? 'now' : 'دلوقتي';
  if (s < 3600) { const m = Math.floor(s / 60); return en ? `${n(m, lang)} min ago` : `من ${n(m, lang)} دقيقة`; }
  if (s < 86400) { const h = Math.floor(s / 3600); return en ? `${n(h, lang)} h ago` : `من ${n(h, lang)} ساعة`; }
  if (s < 86400 * 30) { const d = Math.floor(s / 86400); return en ? `${n(d, lang)} d ago` : `من ${n(d, lang)} يوم`; }
  return date(t, lang);
}
