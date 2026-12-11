// Paymob (Egypt) payment client. SANDBOX-READY SKELETON: not mounted in index.js, no keys in the repo.
// Based on the official MIT-licensed Paymob integration reference
// (github.com/PaymobAccept/Paymob-AI-Integration-Skill, references/code-nodejs.md and hmac-verification.md).
// Uses only Node built-ins (fetch + crypto). All secrets come from env; nothing here moves real money
// until the owner sets PAYMOB_* live keys and mounts the routes.
import crypto from 'node:crypto';

export function paymobConfig(env = process.env) {
  const need = ['PAYMOB_SECRET_KEY', 'PAYMOB_PUBLIC_KEY', 'PAYMOB_HMAC_SECRET', 'PAYMOB_INTEGRATION_ID_CARD', 'APP_URL'];
  const missing = need.filter((k) => !env[k]);
  return {
    ok: missing.length === 0, missing,
    base: (env.PAYMOB_BASE_URL || 'https://accept.paymob.com').replace(/\/$/, ''),
    secret: env.PAYMOB_SECRET_KEY, pub: env.PAYMOB_PUBLIC_KEY, hmacSecret: env.PAYMOB_HMAC_SECRET,
    cardId: Number(env.PAYMOB_INTEGRATION_ID_CARD), appUrl: (env.APP_URL || '').replace(/\/$/, ''),
    test: String(env.PAYMOB_SECRET_KEY || '').startsWith('egy_sk_test_') || String(env.PAYMOB_SECRET_KEY || '').includes('_test_'),
  };
}

// amount is always integer piasters computed server-side from your own record, never from the browser
export async function createIntention(cfg, { amountCents, specialReference, customer, items = [] }, fetchImpl = fetch) {
  if (!cfg.ok) throw new Error('Paymob not configured: ' + cfg.missing.join(', '));
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('amountCents must be a positive integer');
  if (!customer || !customer.phone) throw new Error('customer.phone is required');
  const r = await fetchImpl(cfg.base + '/v1/intention/', {
    method: 'POST',
    headers: { Authorization: `Token ${cfg.secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountCents, currency: 'EGP', payment_methods: [cfg.cardId], items,
      special_reference: String(specialReference),
      billing_data: {
        first_name: customer.firstName || 'NA', last_name: customer.lastName || 'NA', email: customer.email || 'na@example.com',
        phone_number: customer.phone, apartment: 'NA', floor: 'NA', street: 'NA', building: 'NA',
        shipping_method: 'NA', postal_code: 'NA', city: 'NA', state: 'NA', country: 'EGY',
      },
      customer: { first_name: customer.firstName || 'NA', last_name: customer.lastName || 'NA', email: customer.email || 'na@example.com' },
      notification_url: cfg.appUrl + '/api/paymob/webhook',
      redirection_url: cfg.appUrl + '/payment/complete',
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('Paymob intention failed: HTTP ' + r.status);
  const data = await r.json();
  return { id: data.id, clientSecret: data.client_secret };
}

export const checkoutUrl = (cfg, clientSecret) =>
  `${cfg.base}/unifiedcheckout/?publicKey=${encodeURIComponent(cfg.pub)}&clientSecret=${encodeURIComponent(clientSecret)}`;

// Transaction webhook HMAC: SHA-512 over 20 fields of body.obj in this exact order, compared in constant time.
export function verifyTransactionHmac(hmacSecret, obj, received) {
  try {
    const f = [obj.amount_cents, obj.created_at, obj.currency, obj.error_occured, obj.has_parent_transaction, obj.id,
      obj.integration_id, obj.is_3d_secure, obj.is_auth, obj.is_capture, obj.is_refunded, obj.is_standalone_payment,
      obj.is_voided, obj.order.id, obj.owner, obj.pending, obj.source_data.pan, obj.source_data.sub_type,
      obj.source_data.type, obj.success];
    const computed = Buffer.from(crypto.createHmac('sha512', hmacSecret).update(f.map(String).join('')).digest('hex'), 'utf8');
    const got = Buffer.from(String(received ?? ''), 'utf8');
    return computed.length === got.length && crypto.timingSafeEqual(computed, got);
  } catch { return false; }
}
