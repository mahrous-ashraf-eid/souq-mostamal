// Money, one unit, everywhere.
//
// Prices were stored as REAL in Egyptian pounds: listings.price, offers.amount, offers.counter_amount,
// rent_requests.total, rent_requests.rate, wanted_posts.max_budget, price_history.price and the three
// rent columns on a listing. Floating point and money do not mix: a price of 250 can be stored as
// 250.00000000000003, a total built from three offers is not the number anyone typed, and the database
// cannot tell a price from a price-shaped string. From here on the stored and transported value is an
// integer count of piastres: 1 EGP = 100 piastres, the smallest unit the currency has.
//
// The switch is made in two steps so no route has to be rewritten in the same commit that changes the
// schema:
//   1. expand (migration 12): every money column gains a <name>_minor twin, backfilled from the old
//      column and kept in sync by a trigger while old code still writes the old column;
//   2. contract (a later migration): once no code reads or writes the old column, it is dropped and
//      _minor is the only one left.
// MONEY_COLUMNS is the single list of which columns hold money, so the migration, the schema check and
// the tests cannot disagree about it.

import { num } from './format.js';

export const MINOR_PER_EGP = 100;

// Every entry here is an amount of money in EGP. Not a bound, not a count, not a duration.
//
// rent_min and rent_max were on this list and they are the number of MONTHS a rental can run for: the
// route compares periods against them (index.js:1668-1669) and validation requires an integer >= 1
// (index.js:1539-1541). The minor-column trigger multiplies every entry by 100, so a minimum of 6 months
// was being mirrored as 600 in rent_min_minor. Nothing reads that column today, which is exactly why it
// would have survived review: the two columns agree with each other, and the day the old column is
// dropped the minimum becomes 600 months and every rent request is refused as too short.
export const MONEY_COLUMNS = [
  { table: 'listings', column: 'price', minor: 'price_minor' },
  { table: 'listings', column: 'rent_deposit', minor: 'rent_deposit_minor' },
  { table: 'offers', column: 'amount', minor: 'amount_minor' },
  { table: 'offers', column: 'counter_amount', minor: 'counter_amount_minor' },
  { table: 'rent_requests', column: 'total', minor: 'total_minor' },
  { table: 'rent_requests', column: 'rate', minor: 'rate_minor' },
  { table: 'wanted_posts', column: 'max_budget', minor: 'max_budget_minor' },
  { table: 'price_history', column: 'price', minor: 'price_minor' },
];

// EGP -> integer piastres. Throws on anything that is not a finite number, because a price that is
// not a number is a bug upstream and rounding it quietly would hide it.
export function toMinor(egp) {
  if (egp === null || egp === undefined || egp === '') return null;
  const n = typeof egp === 'number' ? egp : Number(egp);
  if (!Number.isFinite(n)) throw new TypeError(`not a money value: ${String(egp)}`);
  const minor = Math.round(n * MINOR_PER_EGP);
  if (!Number.isSafeInteger(minor)) throw new RangeError(`money value out of range: ${String(egp)}`);
  return minor;
}

// integer piastres -> EGP. Only for the legacy columns, display, and reading old rows: code that
// computes with money works in minor units.
export function fromMinor(minor) {
  if (minor === null || minor === undefined || minor === '') return null;
  const n = Number(minor);
  if (!Number.isInteger(n)) throw new TypeError(`not a minor-unit value: ${String(minor)}`);
  return n / MINOR_PER_EGP;
}

// True when a pound value has no fraction of a piastre, so converting it loses nothing.
export function isWholePaisa(egp) {
  if (egp === null || egp === undefined) return true;
  const n = Number(egp);
  if (!Number.isFinite(n)) return false;
  const scaled = n * MINOR_PER_EGP;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

// What a person sees: 25000 -> "٢٥٠ ج.م". Arabic-Indic digits, same as the rest of the app.
export function formatEGP(minor, { currency = true } = {}) {
  if (minor === null || minor === undefined) return '';
  const egp = fromMinor(minor);
  const digits = Number.isInteger(egp) ? 0 : 2;
  const text = num(egp, 'ar', { minimumFractionDigits: digits, maximumFractionDigits: 2 });
  return currency ? `${text} ج.م` : text;
}

// What a person types: "٢٥٠", "250", "250.5", "1,250" -> integer piastres. Returns null for an empty
// field so a caller can tell "not filled" from "zero".
export function parseEGPInput(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const normalized = text
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[,\u066C\u060C\s]/g, '');
  if (!/^-?\d*(\.\d*)?$/.test(normalized)) throw new TypeError(`not a price: ${text}`);
  const n = Number(normalized);
  if (!Number.isFinite(n)) throw new TypeError(`not a price: ${text}`);
  return toMinor(n);
}
