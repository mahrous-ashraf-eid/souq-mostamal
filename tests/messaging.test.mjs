// Channel choice for sign-in codes: WhatsApp first, SMS as the automatic fallback.
// The SMS adapter reads its config when server/sms.js loads, so the env is set here first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

process.env.SOUQ_SMS_PROVIDER_URL = 'https://sms.example.test/send';
process.env.SOUQ_SMS_PROVIDER_KEY = 'test-key';

const { createMessenger, waPhone, classifyMetaError, createBudget, CHANNEL_BROKEN } = await import('../server/messaging.js');

const WA_ENV = { SOUQ_WA_TOKEN: 'wa-token', SOUQ_WA_PHONE_ID: '1234567890' };

function recorder({ waOk = true, smsOk = true } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null, auth: opts.headers?.Authorization });
    if (String(url).includes('graph.facebook.com')) return { ok: waOk, status: waOk ? 200 : 500 };
    return { ok: smsOk, status: smsOk ? 200 : 500 };
  };
  return { calls, fetchImpl, wa: () => calls.filter((c) => c.url.includes('graph.facebook.com')), sms: () => calls.filter((c) => !c.url.includes('graph.facebook.com')) };
}

test('waPhone normalizes an Egyptian local number to E.164 digits', () => {
  assert.equal(waPhone('01012345678'), '201012345678');
  assert.equal(waPhone('+20 101 234 5678'), '201012345678');
  assert.equal(waPhone('201012345678'), '201012345678');
  assert.equal(waPhone(''), '');
});

test('WhatsApp goes first and its template carries the code', async () => {
  const r = recorder();
  const m = createMessenger(WA_ENV, r.fetchImpl);
  const out = await m.sendCode('01012345678', '4821');
  assert.equal(out.delivered, true);
  assert.equal(out.channel, 'whatsapp');
  assert.equal(out.fallback, false);
  assert.equal(r.wa().length, 1);
  assert.equal(r.sms().length, 0);
  const body = r.wa()[0].body;
  assert.equal(body.to, '201012345678');
  assert.equal(body.type, 'template');
  assert.equal(body.template.components[0].parameters[0].text, '4821');
});

test('a failed WhatsApp send falls back to SMS and says so', async () => {
  const r = recorder({ waOk: false });
  const m = createMessenger(WA_ENV, r.fetchImpl);
  const out = await m.sendCode('01012345678', '9999');
  assert.equal(out.delivered, true);
  assert.equal(out.channel, 'sms');
  assert.equal(out.fallback, true);
  assert.equal(r.wa().length, 1);
  assert.equal(r.sms().length, 1);
  assert.match(r.sms()[0].body.text, /9999/);
});

test('a number with no WhatsApp (send throws) still lands on SMS', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('graph.facebook.com')) throw new Error('recipient not on whatsapp');
    return { ok: true, status: 200 };
  };
  const m = createMessenger(WA_ENV, fetchImpl);
  const out = await m.sendCode('01012345678', '1111');
  assert.equal(out.delivered, true);
  assert.equal(out.channel, 'sms');
  assert.equal(out.fallback, true);
});

test('with WhatsApp unconfigured the messenger goes straight to SMS', async () => {
  const r = recorder();
  const m = createMessenger({ ...WA_ENV, SOUQ_WA_TOKEN: '' }, r.fetchImpl);
  const out = await m.sendCode('01012345678', '1234');
  assert.equal(out.channel, 'sms');
  assert.equal(out.fallback, false);
  assert.equal(r.wa().length, 0);
  assert.equal(m.whatsappConfigured(), false);
});

test('SOUQ_OTP_CHANNEL=sms keeps SMS first even when WhatsApp is configured', async () => {
  const r = recorder();
  const m = createMessenger({ ...WA_ENV, SOUQ_OTP_CHANNEL: 'sms' }, r.fetchImpl);
  const out = await m.sendCode('01012345678', '1234');
  assert.equal(out.channel, 'sms');
  assert.equal(m.preferred, 'sms');
  assert.equal(r.wa().length, 0);
});

test('nothing configured means nothing is claimed as delivered', async () => {
  const script = `
    process.env.SOUQ_SMS_PROVIDER_URL = '';
    process.env.SOUQ_SMS_PROVIDER_KEY = '';
    const { createMessenger } = await import('./server/messaging.js');
    const m = createMessenger({ SOUQ_WA_TOKEN: '', SOUQ_WA_PHONE_ID: '' }, async () => ({ ok: true }));
    const out = await m.sendCode('01012345678', '1234');
    console.log(JSON.stringify({ out, configured: m.configured() }));
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(parsed.out.delivered, false);
  assert.equal(parsed.out.channel, null);
  assert.equal(parsed.configured, false);
});

test('the 60-second unconfirmed window is a setting, not a hardcoded number', () => {
  assert.equal(createMessenger({}, async () => ({ ok: true })).unconfirmedFallbackMs, 60000);
  assert.equal(createMessenger({ SOUQ_OTP_UNCONFIRMED_FALLBACK_MS: '45000' }, async () => ({ ok: true })).unconfirmedFallbackMs, 45000);
});

// ---------- billing errors, the daily counter and the spend cap ----------

test('a Meta billing rejection is classified as billing, not as a bad number', () => {
  const body = { error: { code: 131042, type: 'OAuthException', message: 'Business eligibility: payment issue' } };
  assert.equal(classifyMetaError(400, body), 'billing');
  assert.equal(CHANNEL_BROKEN.has('billing'), true);
  assert.equal(classifyMetaError(402, {}), 'billing');
});

test('the other failure kinds are told apart', () => {
  assert.equal(classifyMetaError(401, { error: { code: 190, type: 'OAuthException' } }), 'auth');
  assert.equal(classifyMetaError(400, { error: { code: 131048, message: 'Spam rate limit hit' } }), 'rate_limit');
  assert.equal(classifyMetaError(429, {}), 'rate_limit');
  assert.equal(classifyMetaError(400, { error: { code: 131026, message: 'Message undeliverable' } }), 'undeliverable');
  assert.equal(classifyMetaError(400, { error: { code: 100, message: 'Invalid parameter' } }), 'bad_request');
  assert.equal(classifyMetaError(503, {}), 'meta_down');
  // a number without WhatsApp is the user's problem, not a broken channel
  assert.equal(CHANNEL_BROKEN.has('undeliverable'), false);
});

test('a billing rejection still gets the code out by SMS and names the reason', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('graph.facebook.com')) {
      return { ok: false, status: 400, json: async () => ({ error: { code: 131042, message: 'payment issue' } }) };
    }
    return { ok: true, status: 200 };
  };
  const m = createMessenger(WA_ENV, fetchImpl);
  const out = await m.sendCode('01012345678', '4821');
  assert.equal(out.delivered, true);
  assert.equal(out.channel, 'sms');
  assert.equal(out.channelBroken, 'billing');
  assert.equal(out.tried[0].kind, 'billing');
});

test('an undeliverable number falls back quietly, with no channel alarm', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('graph.facebook.com')) {
      return { ok: false, status: 400, json: async () => ({ error: { code: 131026, message: 'Message undeliverable' } }) };
    }
    return { ok: true, status: 200 };
  };
  const m = createMessenger(WA_ENV, fetchImpl);
  const out = await m.sendCode('01012345678', '4821');
  assert.equal(out.channel, 'sms');
  assert.equal(out.channelBroken, undefined);
});

test('the daily spend cap stops the WhatsApp send before it happens', async () => {
  let calls = 0;
  const fetchImpl = async (url) => { if (String(url).includes('graph.facebook.com')) calls++; return { ok: true, status: 200 }; };
  const budget = createBudget({ dailyCapEgp: 1, costPerMessageEgp: 1, limit24h: 250 });
  const m = createMessenger(WA_ENV, fetchImpl, budget);
  const first = await m.sendCode('01012345678', '1111');
  assert.equal(first.channel, 'whatsapp');
  assert.equal(calls, 1);
  const second = await m.sendCode('01012345679', '2222');
  assert.equal(second.channel, 'sms');            // cap reached, so the code goes by SMS
  assert.equal(second.tried[0].kind, 'daily_spend_cap');
  assert.equal(calls, 1);                          // nothing reached Meta the second time
});

test('the spend alerts fire at half, at four fifths and at the cap', () => {
  const budget = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250 });
  for (let i = 0; i < 10; i++) budget.record('0100000000' + i);
  const keys = budget.alerts().map((a) => a.key);
  assert.deepEqual(keys, ['spend_50', 'spend_80', 'spend_cap']);
  assert.equal(budget.canSend().ok, false);
  assert.equal(budget.canSend().reason, 'daily_spend_cap');
});

test('the 24h people ceiling is counted apart from the money', () => {
  const budget = createBudget({ dailyCapEgp: 1000, costPerMessageEgp: 0, limit24h: 3 });
  for (let i = 0; i < 3; i++) budget.record('0100000000' + i);
  assert.equal(budget.canSend().ok, false);
  assert.equal(budget.canSend().reason, 'daily_people_cap');
  budget.record('01000000000');   // the same person again is not a new person
  assert.equal(budget.snapshot().people, 3);
});

// ---------- delivery status: the fallback is a fact, not a guess ----------

const wamidFetch = () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('graph.facebook.com')) return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.abc123' }] }) };
    return { ok: true, status: 200 };
  };
  return { calls, fetchImpl };
};

test('the WhatsApp send carries the message id Meta answered with', async () => {
  const { fetchImpl } = wamidFetch();
  const m = createMessenger(WA_ENV, fetchImpl);
  const out = await m.sendCode('01012345678', '4821');
  assert.equal(out.channel, 'whatsapp');
  assert.equal(out.messageId, 'wamid.abc123');
  assert.equal(out.unconfirmed, true);
});

test('a send with no delivery status is repeated by SMS inside the window', async () => {
  const { calls, fetchImpl } = wamidFetch();
  const m = createMessenger({ ...WA_ENV, SOUQ_OTP_UNCONFIRMED_FALLBACK_MS: '30' }, fetchImpl);
  let fired = null;
  const out = await m.sendCode('01012345678', '4821', { onUnconfirmed: (x) => { fired = x; } });
  assert.equal(out.messageId, 'wamid.abc123');
  assert.equal(m.pendingFallback(), 1);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(fired?.messageId, 'wamid.abc123');
  assert.equal(fired?.code, '4821');
  assert.equal(m.pendingFallback(), 0);
  assert.equal(calls.filter((c) => !c.includes('graph.facebook.com')).length, 0); // the callback decides, not the module
});

test('a delivered status cancels the fallback before it fires', async () => {
  const { fetchImpl } = wamidFetch();
  const m = createMessenger({ ...WA_ENV, SOUQ_OTP_UNCONFIRMED_FALLBACK_MS: '40' }, fetchImpl);
  let fired = false;
  const out = await m.sendCode('01012345678', '4821', { onUnconfirmed: () => { fired = true; } });
  assert.equal(m.confirmDelivery(out.messageId), true);
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(fired, false);
  assert.equal(m.confirmDelivery(out.messageId), false); // nothing left to cancel
});

test('the SMS-only path is available for the fallback and reports honestly', async () => {
  const { fetchImpl } = wamidFetch();
  const m = createMessenger(WA_ENV, fetchImpl);
  assert.equal(await m.sendSmsOnly('01012345678', '4821'), true);
});
