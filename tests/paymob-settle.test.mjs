// What a Paymob webhook is allowed to do.
//
// Two defects were measured here before this test existed: nothing compared `amount_cents` in the webhook
// to the amount the server had asked for, and a repeated delivery of the same transaction ran twice. The
// first lets a 5 EGP payment settle a 500 EGP order; the second grants twice what was paid for once.
//
// Every case below drives the real settlement function against a real SQLite database built from this
// tree's own migrations, with a real HMAC computed the way the provider computes it. The last case asks
// the mounted route, which must refuse everything while the provider is not configured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { settleTransaction, referenceOf } from '../server/payments/settle.js';

const SECRET = 'test-hmac-secret';
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/paymob-settle.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-settle-'));
delete process.env.SOUQ_DB;
process.env.SOUQ_DATA_DIR = dir;
const { default: appDb } = await import(`../server/db.js?settle=${Date.now()}`);
const template = appDb.serialize();
let seq = 0;
function fresh() {
  const file = path.join(dir, `s${seq++}.db`);
  fs.writeFileSync(file, template);
  return new Database(file);
}

// The provider's transaction object, and its signature over the 20 fields in the provider's order.
function transaction(over = {}) {
  return {
    amount_cents: 50000, created_at: '2026-12-10T10:00:00', currency: 'EGP', error_occured: false,
    has_parent_transaction: false, id: 9001, integration_id: 7, is_3d_secure: true, is_auth: false,
    is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
    order: { id: 55, merchant_order_id: 'BOOST-1' }, owner: 3, pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true, ...over,
  };
}
const sign = (secret, o) => crypto.createHmac('sha512', secret).update([o.amount_cents, o.created_at, o.currency, o.error_occured, o.has_parent_transaction, o.id, o.integration_id, o.is_3d_secure, o.is_auth, o.is_capture, o.is_refunded, o.is_standalone_payment, o.is_voided, o.order.id, o.owner, o.pending, o.source_data.pan, o.source_data.sub_type, o.source_data.type, o.success].join('')).digest('hex');

function withIntent(db, { reference = 'BOOST-1', amountCents = 50000, currency = 'EGP' } = {}) {
  db.prepare("INSERT INTO payment_intents(reference, user_id, purpose, amount_cents, currency) VALUES (?,1,'boost',?,?)").run(reference, amountCents, currency);
  return db.prepare('SELECT * FROM payment_intents WHERE reference=?').get(reference);
}
const events = (db) => db.prepare('SELECT * FROM payment_events ORDER BY id').all();
const intentOf = (db, reference) => db.prepare('SELECT * FROM payment_intents WHERE reference=?').get(reference);

test('a matching, signed, successful transaction settles the intent exactly once', () => {
  const db = fresh();
  withIntent(db);
  const obj = transaction();
  const out = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(out.verdict, 'applied');
  assert.equal(out.http, 200);
  assert.equal(out.first_payment, true);
  const intent = intentOf(db, 'BOOST-1');
  assert.ok(intent.paid_at, 'the intent must be marked paid');
  assert.equal(intent.paid_transaction_id, 9001);
  assert.equal(events(db).length, 1);
  assert.equal(events(db)[0].verdict, 'applied');
});

test('the same transaction delivered twice changes nothing the second time', () => {
  const db = fresh();
  withIntent(db);
  const obj = transaction();
  const first = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  const paidAt = intentOf(db, 'BOOST-1').paid_at;
  // The provider retries: same id, same signature, possibly a minute later.
  const second = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(first.verdict, 'applied');
  assert.equal(second.verdict, 'already_applied');
  assert.equal(second.http, 200, 'a duplicate is not an error for the provider to retry forever');
  assert.equal(events(db).length, 1, 'a second delivery must not write a second event');
  assert.equal(intentOf(db, 'BOOST-1').paid_at, paidAt, 'paid_at must not be re-stamped by a retry');
});

test('an amount that does not match the stored intention settles nothing and is recorded as a mismatch', () => {
  const db = fresh();
  withIntent(db, { amountCents: 50000 });
  // The provider says it charged 5.00 EGP for a 500.00 EGP order.
  const obj = transaction({ amount_cents: 500 });
  const out = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(out.verdict, 'amount_mismatch');
  assert.equal(out.http, 409);
  assert.equal(out.expected, 50000);
  assert.equal(out.got, 500);
  assert.equal(intentOf(db, 'BOOST-1').paid_at, null, 'a mismatched amount must not mark the intent paid');
  const rows = events(db);
  assert.equal(rows.length, 1, 'the refusal is evidence and has to be recorded');
  assert.equal(rows[0].verdict, 'amount_mismatch');
  assert.equal(rows[0].amount_cents, 500);
});

test('a currency other than the one asked for is refused for the same reason', () => {
  const db = fresh();
  withIntent(db, { currency: 'EGP' });
  const obj = transaction({ currency: 'USD' });
  const out = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(out.verdict, 'currency_mismatch');
  assert.equal(intentOf(db, 'BOOST-1').paid_at, null);
});

test('a forged or incomplete signature never reaches the database', () => {
  const db = fresh();
  withIntent(db);
  const obj = transaction();
  const good = sign(SECRET, obj);
  const forged = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign('other-secret', obj), obj });
  const tampered = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: good, obj: { ...obj, amount_cents: 1 } });
  const missing = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: '', obj });
  assert.equal(forged.verdict, 'bad_signature');
  assert.equal(forged.http, 403);
  assert.equal(tampered.verdict, 'bad_signature');
  assert.equal(missing.verdict, 'bad_signature');
  assert.equal(events(db).length, 0, 'a forged delivery must leave no trace at all');
  assert.equal(intentOf(db, 'BOOST-1').paid_at, null);
});

test('a payment for an order we do not know is logged, not settled', () => {
  const db = fresh();
  withIntent(db, { reference: 'BOOST-1' });
  const obj = transaction({ order: { id: 56, merchant_order_id: 'SOMETHING-ELSE' } });
  const out = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(out.verdict, 'unknown_reference');
  assert.equal(out.http, 202);
  assert.equal(events(db).length, 1);
  assert.equal(intentOf(db, 'BOOST-1').paid_at, null);
});

test('a declined transaction is recorded and settles nothing', () => {
  const db = fresh();
  withIntent(db);
  const obj = transaction({ success: false });
  const out = settleTransaction(db, { hmacSecret: SECRET, receivedHmac: sign(SECRET, obj), obj });
  assert.equal(out.verdict, 'not_successful');
  assert.equal(intentOf(db, 'BOOST-1').paid_at, null);
  assert.equal(events(db)[0].success, 0);
});

test('the transaction id is unique in the table itself, not only in the code that checks it', () => {
  // A structural assertion: the check above could be removed or bypassed, and this is what still holds.
  const db = fresh();
  db.prepare("INSERT INTO payment_events(transaction_id, amount_cents, success, verdict) VALUES (9001, 100, 1, 'applied')").run();
  assert.throws(
    () => db.prepare("INSERT INTO payment_events(transaction_id, amount_cents, success, verdict) VALUES (9001, 100, 1, 'applied')").run(),
    /UNIQUE/,
  );
});

test('the reference the provider returns is the one we sent', () => {
  assert.equal(referenceOf({ order: { merchant_order_id: 'BOOST-1' } }), 'BOOST-1');
  assert.equal(referenceOf({ special_reference: 'BOOST-2' }), 'BOOST-2');
  assert.equal(referenceOf({}), '');
  assert.equal(referenceOf(null), '');
});

test('the mounted route refuses everything while the provider is not configured', async () => {
  // The route moves money. With no PAYMOB_* keys it must answer 503 rather than trust the body, and it
  // must do that before it reads anything out of it.
  const r = await fetch(B + '/api/paymob/webhook?hmac=abc', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ obj: transaction() }),
  });
  const j = await r.json().catch(() => ({}));
  assert.equal(r.status, 503);
  assert.match(String(j.error || ''), /not configured/);
});
