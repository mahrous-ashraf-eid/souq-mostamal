// The WhatsApp webhook: the GET handshake, the signed POST, and what a delivery status changes.
//   node test/with-server.cjs tests/wa-webhook.test.mjs
import crypto from 'node:crypto';

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/wa-webhook.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const SECRET = process.env.SOUQ_WA_APP_SECRET || 'test-app-secret';
const VERIFY = process.env.SOUQ_WA_VERIFY_TOKEN || 'test-verify-token';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const sign = (raw) => 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
const post = async (payload, { signature = null, raw = null } = {}) => {
  const body = raw ?? JSON.stringify(payload);
  const r = await fetch(`${B}/api/whatsapp/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(signature ? { 'X-Hub-Signature-256': signature } : {}) },
    body,
  });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
const statusPayload = (id, status, extra = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1234', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', statuses: [{ id, status, recipient_id: '201012345678', timestamp: '1', ...extra }] } }] }],
});

// 1) the handshake Meta does when the URL is saved
const handshake = await fetch(`${B}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY)}&hub.challenge=4242`);
const challenge = await handshake.text();
ok('the handshake answers with the challenge', handshake.status === 200 && challenge === '4242', `${handshake.status} ${challenge}`);
const wrong = await fetch(`${B}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=4242`);
ok('a wrong verify token is refused', wrong.status === 403, wrong.status);
const noMode = await fetch(`${B}/api/whatsapp/webhook?hub.verify_token=${VERIFY}`);
ok('a handshake without the subscribe mode is refused', noMode.status === 400, noMode.status);

// 2) an unsigned POST is refused
const unsigned = await post(statusPayload('wamid.unsigned', 'delivered'));
ok('an unsigned status is refused', unsigned.s === 403, unsigned.s);

// 3) a signature over a different body is refused
const forged = await post(statusPayload('wamid.forged', 'delivered'), { signature: sign('{"entry":[]}') });
ok('a signature that does not match the body is refused', forged.s === 403, forged.s);

// 4) a properly signed status is accepted and counted
const signed = await post(statusPayload('wamid.test1', 'delivered'), { signature: sign(JSON.stringify(statusPayload('wamid.test1', 'delivered'))) });
ok('a signed delivery status is accepted', signed.s === 200 && signed.j?.handled === 1, JSON.stringify(signed.j));

// 5) a failure status carries Meta's error code through
const p = statusPayload('wamid.test2', 'failed', { errors: [{ code: 131042, title: 'payment issue' }] });
const failed = await post(p, { signature: sign(JSON.stringify(p)) });
ok('a failed status is accepted', failed.s === 200 && failed.j?.handled === 1, JSON.stringify(failed.j));

// 6) a batch of statuses is counted in one call
const batch = {
  object: 'whatsapp_business_account',
  entry: [{ id: '1234', changes: [{ field: 'messages', value: { statuses: [
    { id: 'wamid.b1', status: 'sent', recipient_id: '201000000001' },
    { id: 'wamid.b2', status: 'read', recipient_id: '201000000002' },
  ] } }] }],
};
const rawBatch = JSON.stringify(batch);
const many = await post(batch, { signature: sign(rawBatch) });
ok('every status in a batch is counted', many.s === 200 && many.j?.handled === 2, JSON.stringify(many.j));

// 7) an empty body with a valid signature is accepted and changes nothing
const emptyRaw = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
const empty = await post(null, { signature: sign(emptyRaw), raw: emptyRaw });
ok('an empty notification is accepted', empty.s === 200 && empty.j?.handled === 0, JSON.stringify(empty.j));

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
