// What happens when Paymob tells us a transaction happened.
//
// Two defects lived here before this file existed, both measured by architect: nothing compared
// `amount_cents` in the webhook to the amount we asked for, and a repeated delivery of the same
// transaction would run twice. The first lets a payment for 5 EGP settle an order for 500; the second
// grants twice what was paid for once.
//
// The rules, in the order they are applied, because the order is the protection:
//   1. signature first, over the fields the provider signed - a forged "success" never reaches the
//      database at all;
//   2. then the transaction id, which is UNIQUE in payment_events: a repeat is answered as a repeat and
//      changes nothing;
//   3. then the reference, because a payment we cannot tie to an order is evidence, not a settlement;
//   4. then the amount and the currency, which is the comparison that was missing: the intent's own
//      number, written by the server, against what the provider says it charged;
//   5. only then `success`, and only then does the intent become paid - once.
//
// Every branch writes its verdict to payment_events, including the refusals. A refused webhook that
// leaves no trace is a payment nobody can investigate later.
//
// KNOWN LIMIT, written here rather than discovered later: `paid_at IS NULL` protects against a duplicate
// delivery, and it does NOT protect against a duplicate arriving after a refund or a reversal, because
// there is no refund path yet and nothing marks an intent unpaid again. When refunds are built, the
// decision has to be made explicitly: a reversal must either move the intent to its own state (so a
// redelivery of the original transaction cannot re-apply) or the settlement must consult the provider's
// own state rather than the absence of a local timestamp. Until then the guard covers exactly one case,
// and this comment is what stops that from being mistaken for two.
import { verifyTransactionHmac } from './paymob.js';

// The reference we sent to the provider comes back on the transaction as the order's merchant_order_id.
// `special_reference` is accepted too because that is the field name we send; if a provider version
// returns it under the original name, the lookup still works.
export function referenceOf(obj) {
  return String((obj && obj.order && obj.order.merchant_order_id) || (obj && obj.special_reference) || '');
}

// The verdicts, so a reader can tell "we did nothing because it was fine" from "we did nothing because
// something was wrong".
export const VERDICTS = ['applied', 'already_applied', 'unknown_reference', 'amount_mismatch', 'currency_mismatch', 'not_successful'];

const HTTP = {
  applied: 200,
  already_applied: 200,
  unknown_reference: 202,   // accepted and logged, not a settlement: the provider should not retry forever
  amount_mismatch: 409,     // the provider must not think this settled; the mismatch needs a human
  currency_mismatch: 409,
  not_successful: 200,      // a declined payment is a delivered message, not an error to retry
  bad_signature: 403,
};

export function settleTransaction(db, { hmacSecret, receivedHmac, obj }) {
  if (!obj || typeof obj !== 'object') return { http: 400, verdict: 'no_transaction', recorded: false };
  // 1. the signature, before anything is read out of the object
  if (!verifyTransactionHmac(hmacSecret, obj, receivedHmac)) {
    return { http: HTTP.bad_signature, verdict: 'bad_signature', recorded: false };
  }

  const transactionId = Number(obj.id);
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    return { http: 400, verdict: 'bad_transaction_id', recorded: false };
  }
  const amountCents = Number(obj.amount_cents);
  const currency = String(obj.currency || '');
  const success = obj.success === true;
  const reference = referenceOf(obj);

  const record = (verdict, intentId) => db.prepare(
    'INSERT INTO payment_events(transaction_id, reference, intent_id, amount_cents, currency, success, verdict) VALUES (?,?,?,?,?,?,?)',
  ).run(transactionId, reference, intentId ?? null, Number.isFinite(amountCents) ? amountCents : 0, currency, success ? 1 : 0, verdict);

  const already = db.prepare('SELECT verdict FROM payment_events WHERE transaction_id=?').get(transactionId);
  // 2. the repeat. Answered with the verdict of the first delivery, so a provider retrying gets the same
  // answer it got the first time, and nothing is written.
  if (already) return { http: HTTP.already_applied, verdict: 'already_applied', recorded: false, first: already.verdict };

  // 3. the order this payment claims to be for
  const intent = reference ? db.prepare('SELECT * FROM payment_intents WHERE reference=?').get(reference) : null;
  if (!intent) {
    record('unknown_reference');
    return { http: HTTP.unknown_reference, verdict: 'unknown_reference', recorded: true };
  }

  // 4. the comparison that was missing
  if (currency !== intent.currency) {
    record('currency_mismatch', intent.id);
    return { http: HTTP.currency_mismatch, verdict: 'currency_mismatch', recorded: true, expected: intent.currency, got: currency };
  }
  if (amountCents !== intent.amount_cents) {
    record('amount_mismatch', intent.id);
    return { http: HTTP.amount_mismatch, verdict: 'amount_mismatch', recorded: true, expected: intent.amount_cents, got: amountCents };
  }

  // 5. a declined payment is recorded and settles nothing
  if (!success) {
    record('not_successful', intent.id);
    return { http: HTTP.not_successful, verdict: 'not_successful', recorded: true };
  }

  // The write is one transaction: the event and the intent's paid marker are both or neither. `paid_at IS
  // NULL` in the WHERE means a concurrent second delivery that got past the check above still cannot
  // stamp over the first, and the UNIQUE on transaction_id means it cannot insert a second event either.
  const tx = db.transaction(() => {
    record('applied', intent.id);
    const changed = db.prepare('UPDATE payment_intents SET paid_at=datetime(\'now\'), paid_transaction_id=? WHERE id=? AND paid_at IS NULL')
      .run(transactionId, intent.id).changes;
    return changed;
  });
  try {
    const changed = tx();
    return { http: HTTP.applied, verdict: 'applied', recorded: true, intent_id: intent.id, first_payment: changed === 1 };
  } catch (e) {
    // A lost race on the UNIQUE constraint is the duplicate case, not an error: the other delivery won
    // and this one has nothing left to do.
    if (String(e && e.code) === 'SQLITE_CONSTRAINT_UNIQUE') return { http: HTTP.already_applied, verdict: 'already_applied', recorded: false };
    throw e;
  }
}
