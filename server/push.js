// Push hook. No provider is connected, so this reports why it did nothing instead of pretending.
// TODO(provider): FCM for Android + APNs for iOS behind one relay that takes {tokens, title, body,
// data}. Both need accounts and keys, which is the owner's decision (money + accounts), so nothing
// is wired here. When a provider exists: set SOUQ_PUSH_PROVIDER_URL/KEY and this file needs no
// change beyond the body shape of the POST below.
const URL_ = String(process.env.SOUQ_PUSH_PROVIDER_URL || '');
const KEY = String(process.env.SOUQ_PUSH_PROVIDER_KEY || '');
const TIMEOUT = Number(process.env.SOUQ_PUSH_TIMEOUT_MS || 5000);

export const pushConfigured = () => !!(URL_ && KEY);

// index.js installs the lookup so this module never imports the database (no import cycle).
/** @type {(userId: number | string) => Array<{ token?: string }>} */
let resolveDevices = () => [];
export function setDeviceResolver(fn) { resolveDevices = fn; }

export async function sendPush(tokens, payload, fetchImpl = fetch) {
  if (!tokens.length) return { sent: 0, reason: 'no_devices' };
  if (!pushConfigured()) return { sent: 0, reason: 'not_configured' };
  try {
    const r = await fetchImpl(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ tokens, ...payload }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return { sent: r.ok ? tokens.length : 0, reason: r.ok ? 'sent' : 'provider_error' };
  } catch { return { sent: 0, reason: 'provider_error' }; }
}

// Fire-and-forget: a notification must never fail because a push provider is slow or missing.
export function queuePush(userId, payload) {
  try {
    const tokens = resolveDevices(userId).map((d) => d.token).filter(Boolean);
    if (!tokens.length) return;
    sendPush(tokens, payload).catch(() => {});
  } catch { /* never throw from a notification */ }
}
