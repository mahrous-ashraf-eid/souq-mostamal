import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { paymobConfig, createIntention, checkoutUrl, verifyTransactionHmac } from '../server/payments/paymob.js';

const obj = { amount_cents: 5000, created_at: '2026-11-28T10:00:00', currency: 'EGP', error_occured: false, has_parent_transaction: false, id: 99, integration_id: 7, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 55 }, owner: 3, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true };
const sign = (secret, o) => crypto.createHmac('sha512', secret).update([o.amount_cents, o.created_at, o.currency, o.error_occured, o.has_parent_transaction, o.id, o.integration_id, o.is_3d_secure, o.is_auth, o.is_capture, o.is_refunded, o.is_standalone_payment, o.is_voided, o.order.id, o.owner, o.pending, o.source_data.pan, o.source_data.sub_type, o.source_data.type, o.success].join('')).digest('hex');

test('webhook HMAC: valid passes; tampered amount, wrong secret, missing hmac all fail', () => {
  const good = sign('test-secret', obj);
  assert.equal(verifyTransactionHmac('test-secret', obj, good), true);
  assert.equal(verifyTransactionHmac('test-secret', { ...obj, amount_cents: 1 }, good), false);
  assert.equal(verifyTransactionHmac('other', obj, good), false);
  assert.equal(verifyTransactionHmac('test-secret', obj, undefined), false);
  assert.equal(verifyTransactionHmac('test-secret', {}, good), false);
});

test('config reports missing keys and refuses to create an intention without them', async () => {
  const cfg = paymobConfig({});
  assert.equal(cfg.ok, false);
  await assert.rejects(createIntention(cfg, { amountCents: 100, specialReference: 'x', customer: { phone: '01000000000' } }), /not configured/);
});

test('intention: token auth header, integer cents, phone required, merchant reference passed', async () => {
  const cfg = paymobConfig({ PAYMOB_SECRET_KEY: 'egy_sk_test_x', PAYMOB_PUBLIC_KEY: 'egy_pk_test_x', PAYMOB_HMAC_SECRET: 's', PAYMOB_INTEGRATION_ID_CARD: '123', APP_URL: 'https://example.test' });
  assert.equal(cfg.ok, true); assert.equal(cfg.test, true);
  let seen;
  const fake = async (url, o) => { seen = { url, o }; return { ok: true, json: async () => ({ id: 1, client_secret: 'cs_abc' }) }; };
  const r = await createIntention(cfg, { amountCents: 2500, specialReference: 'L-9', customer: { phone: '01000000000' } }, fake);
  assert.equal(seen.url, 'https://accept.paymob.com/v1/intention/');
  assert.equal(seen.o.headers.Authorization, 'Token egy_sk_test_x');
  const body = JSON.parse(seen.o.body);
  assert.equal(body.amount, 2500); assert.equal(body.special_reference, 'L-9'); assert.deepEqual(body.payment_methods, [123]);
  assert.equal(checkoutUrl(cfg, r.clientSecret), 'https://accept.paymob.com/unifiedcheckout/?publicKey=egy_pk_test_x&clientSecret=cs_abc');
  await assert.rejects(createIntention(cfg, { amountCents: 25.5, specialReference: 'x', customer: { phone: '1' } }, fake), /integer/);
  await assert.rejects(createIntention(cfg, { amountCents: 100, specialReference: 'x', customer: {} }, fake), /phone/);
});
