// The server's side of the one formatter.
//
// This file exists so that the server and the app cannot disagree: it imports the
// same module the screens use (web/src/format.js) instead of keeping a second copy
// of the rules. A price in a notification and a price on a card are the same call.
//
// The names come from the two call sites that need them — server/index.js:14 and
// server/money.js:19 — and the behaviour comes from tests/format.test.mjs, which
// pins both against the hand-written code they replaced.
import { n } from '../web/src/format.js';

// A number as the reader writes it. lang is optional because the money paths never
// pass one: Arabic is the default everywhere, exactly as the client does it.
// options is passed straight through to Intl: server/money.js:70 uses it to keep
// whole pounds at 0 decimals and fractions at 2.
export function num(value, lang = 'ar', options) { return n(value, lang, options); }

// A price in a notification line: "8,500 ج.م" — the same shape the app prints for
// an Arabic reader, including the currency mark's position.
//
// A used-goods marketplace has a designed "no price" state, so this carries the app's
// rule rather than leaving it to each call site: a listing at 0 or with no price reads
// "السعر عند الاتفاق" on a card, and it must read the same in a notification. Two call
// sites (server/index.js:1392 and :1565) already spelled that rule out by hand; with it
// here they cannot drift apart from the app.
export function egp(value) {
  if (!value || Number(value) === 0) return 'السعر عند الاتفاق';
  return `${n(value, 'ar')} ج.م`;
}
