// One place that decides how a sign-in code leaves the server.
//
// The channel is a config decision, not a code decision: WhatsApp (Meta Cloud API, direct,
// no BSP) is the default, and SMS is the automatic fallback when WhatsApp is not configured
// or the send fails. A number with no WhatsApp fails the WhatsApp call and falls through to
// SMS by itself, so the route never has to ask which channel a phone can receive.
//
// The 60-second "not confirmed" fallback is NOT here: it needs delivery status back from
// Meta's webhook (messages.update -> statuses[].status). Until that webhook is wired, this
// module only falls back on a failed send, and `unconfirmedFallbackMs` exposes the window so
// the webhook layer reads the same setting instead of inventing its own.

import { smsConfigured, smsTemplates, sendSms } from './sms.js';

// Meta answers a failed send with an error envelope. The kind matters more than the message:
// a billing rejection is the owner's problem (top up the account), an undeliverable number is the
// user's, and a rate limit is neither. Sends are classified before anything else happens.
export function classifyMetaError(status, body) {
  const err = (body && body.error) || {};
  const code = Number(err.code || 0);
  const sub = Number(err.error_subcode || 0);
  const type = String(err.type || '');
  const text = `${err.message || ''} ${(err.error_data && err.error_data.details) || ''}`.toLowerCase();
  if (/payment|billing|credit|insufficient fund|ad account|prepaid/.test(text) || code === 131042 || sub === 131042) return 'billing';
  if (code === 190 || /oauth/.test(type.toLowerCase()) || status === 401 || status === 403) return 'auth';
  if (code === 131048 || code === 131056 || code === 4 || code === 80007 || status === 429) return 'rate_limit';
  if (code === 131047 || /re-?engagement|24 hour/.test(text)) return 'reengagement';
  if (code === 131026 || /undeliverable|not a whatsapp|invalid.*recipient/.test(text)) return 'undeliverable';
  if (code === 100 || /template|parameter|invalid/.test(text) || status === 400) return 'bad_request';
  if (status === 402) return 'billing';
  if (status >= 500) return 'meta_down';
  return 'unknown';
}

// Kinds that mean "the channel itself is in trouble", not "this user cannot receive it".
export const CHANNEL_BROKEN = new Set(['billing', 'auth', 'rate_limit', 'meta_down']);

// Business-initiated messages per rolling 24h, and the daily spend against a cap. Both are counted
// here so a runaway loop or a broken template cannot spend the month's budget overnight.
export function createBudget({ dailyCapEgp = 100, costPerMessageEgp = 0.6, limit24h = 250, now = () => Date.now(), store = null } = {}) {
  let storeRef = store;
  const memory = [];
  const memoryAlerts = [];
  const rows = (since) => (storeRef ? storeRef.window(since) : memory.filter((r) => r.at >= since));
  const alerted = (key) => (storeRef ? storeRef.alerted(key) : memoryAlerts.some((a) => a.key === key));
  const fire = (alert) => { if (storeRef) storeRef.markAlert(alert.key, alert.at); else memoryAlerts.push(alert); };

  const snapshot = () => {
    const since = now() - 24 * 3600 * 1000;
    const live = rows(since);
    // Summed in piastres, not pounds. 0.6 added 167 times is not 100.2 in binary floating point, and this
    // number decides whether money leaves the account: a spend of 99.99999999999999 against a cap of 100
    // lets one more message out. Every cost is converted to an integer paisa before it is added, and the
    // cap and the alert thresholds are compared as integers too, so the cap and the alerts cannot disagree
    // about where they are.
    const spendMinor = live.reduce((sum, s) => sum + Math.round(Number(s.cost || 0) * 100), 0);
    const capMinor = Math.round(dailyCapEgp * 100);
    const people = new Set(live.map((s) => s.to)).size;
    return { count: live.length, people, spend: spendMinor / 100, spend_minor: spendMinor, cap: dailyCapEgp, cap_minor: capMinor, limit24h, ratio: capMinor > 0 ? spendMinor / capMinor : 1 };
  };

  function canSend() {
    const s = snapshot();
    if (s.spend_minor >= s.cap_minor) return { ok: false, reason: 'daily_spend_cap', ...s };
    if (s.people >= limit24h) return { ok: false, reason: 'daily_people_cap', ...s };
    return { ok: true, ...s };
  }

  function record(to, { channel = 'whatsapp', cost = costPerMessageEgp, at = now() } = {}) {
    const rec = { to: String(to), channel, cost: Number(cost) || 0, at };
    if (storeRef) storeRef.record(rec); else memory.push(rec);
    const s = snapshot();
    for (const threshold of [0.5, 0.8]) {
      const key = `spend_${Math.round(threshold * 100)}`;
      if (s.ratio >= threshold && !alerted(key)) fire({ key, kind: 'spend_threshold', threshold, spend: s.spend, cap: dailyCapEgp, at });
    }
    if (s.spend >= dailyCapEgp && !alerted('spend_cap')) fire({ key: 'spend_cap', kind: 'spend_cap', spend: s.spend, cap: dailyCapEgp, at });
    return s;
  }

  const alerts = () => (storeRef
    ? storeRef.alerts(now() - 24 * 3600 * 1000).map((a) => ({ key: a.key, at: a.at }))
    : memoryAlerts.slice());

  // the same budget object can be pointed at a durable store later, without the callers changing
  const useStore = (s) => { storeRef = s; return s; };

  return { canSend, record, snapshot, alerts, useStore, store: () => storeRef };
}

export const DEFAULTS = {
  SOUQ_OTP_CHANNEL: 'whatsapp',      // whatsapp | sms
  SOUQ_WA_TOKEN: '',
  SOUQ_WA_PHONE_ID: '',
  SOUQ_WA_TEMPLATE: 'souq_verify_code',
  SOUQ_WA_LANG: 'ar',
  SOUQ_WA_TIMEOUT_MS: '5000',
  SOUQ_OTP_UNCONFIRMED_FALLBACK_MS: '60000',
  SOUQ_WA_DAILY_CAP_EGP: '100',       // what a day of codes may cost
  SOUQ_WA_COST_PER_MESSAGE_EGP: '0.6',
  SOUQ_WA_DAILY_PEOPLE: '250',        // Meta's business-initiated ceiling for a new account
};

export const waPhone = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('20')) return digits;
  return '20' + digits.replace(/^0+/, '');
};

export function createMessenger(env = process.env, fetchImpl = fetch, budget = null) {
  const cfg = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (env[k] !== undefined) cfg[k] = String(env[k]);
  const wallet = budget || createBudget({
    dailyCapEgp: Number(cfg.SOUQ_WA_DAILY_CAP_EGP) || 100,
    costPerMessageEgp: Number(cfg.SOUQ_WA_COST_PER_MESSAGE_EGP) || 0.6,
    limit24h: Number(cfg.SOUQ_WA_DAILY_PEOPLE) || 250,
  });

  const preferred = cfg.SOUQ_OTP_CHANNEL.toLowerCase() === 'sms' ? 'sms' : 'whatsapp';
  const whatsappConfigured = () => !!(cfg.SOUQ_WA_TOKEN && cfg.SOUQ_WA_PHONE_ID);

  async function sendWhatsApp(phone, code) {
    if (!whatsappConfigured()) return { ok: false, kind: 'not_configured' };
    const to = waPhone(phone);
    if (!to) return { ok: false, kind: 'bad_number' };
    const gate = wallet.canSend();
    if (!gate.ok) return { ok: false, kind: gate.reason, gate };
    try {
      const r = await fetchImpl(`https://graph.facebook.com/v21.0/${cfg.SOUQ_WA_PHONE_ID}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.SOUQ_WA_TOKEN}` },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: cfg.SOUQ_WA_TEMPLATE,
            language: { code: cfg.SOUQ_WA_LANG },
            components: [{ type: 'body', parameters: [{ type: 'text', text: String(code) }] }],
          },
        }),
        signal: AbortSignal.timeout(Number(cfg.SOUQ_WA_TIMEOUT_MS) || 5000),
      });
      if (r.ok) {
        let body = null;
        try { body = await r.json(); } catch { body = null; }
        const messageId = (body && body.messages && body.messages[0] && body.messages[0].id) || null;
        wallet.record(to);
        return { ok: true, kind: 'sent', messageId };
      }
      let body = null;
      try { body = await r.json(); } catch { body = null; }
      const kind = classifyMetaError(r.status, body);
      return { ok: false, kind, status: r.status, error: (body && body.error) || null };
    } catch (e) {
      return { ok: false, kind: 'network', error: { message: String(e && e.message || e) } };
    }
  }

  // Until the webhook says otherwise, a WhatsApp send is only "sent". If no delivery status arrives
  // inside the window, the code goes out again by SMS; a status that does arrive cancels that.
  const pendingFallback = new Map();
  function armUnconfirmed(messageId, phone, code, onUnconfirmed) {
    const ms = Number(cfg.SOUQ_OTP_UNCONFIRMED_FALLBACK_MS) || 0;
    if (!messageId || !onUnconfirmed || ms <= 0) return false;
    const t = setTimeout(() => {
      pendingFallback.delete(messageId);
      try { onUnconfirmed({ phone, code, messageId }); } catch { }
    }, ms);
    if (t.unref) t.unref();
    pendingFallback.set(messageId, t);
    return true;
  }
  function confirmDelivery(messageId) {
    const t = pendingFallback.get(String(messageId));
    if (!t) return false;
    clearTimeout(t);
    pendingFallback.delete(String(messageId));
    return true;
  }
  const pendingCount = () => pendingFallback.size;

  async function sendSmsOnly(phone, code) {
    if (!smsConfigured()) return false;
    return sendSms(phone, smsTemplates.verify(code), fetchImpl);
  }

  // Sends one code. Returns what actually happened, so the route can report `delivered`
  // honestly instead of claiming a send it never made.
  async function sendCode(phone, code, { onUnconfirmed = null } = {}) {
    const tried = [];
    const order = preferred === 'sms' ? ['sms'] : ['whatsapp', 'sms'];
    let whatsappFailed = false;

    for (const channel of order) {
      if (channel === 'whatsapp') {
        if (!whatsappConfigured()) { tried.push({ channel, skipped: 'not_configured' }); continue; }
        const wa = await sendWhatsApp(phone, code);
        if (wa.ok) {
          armUnconfirmed(wa.messageId, phone, code, onUnconfirmed);
          return { delivered: true, channel: 'whatsapp', fallback: false, messageId: wa.messageId || null, unconfirmed: !!wa.messageId, tried, alerts: wallet.alerts() };
        }
        whatsappFailed = true;
        tried.push({ channel, failed: true, kind: wa.kind, error: wa.error || undefined });
        // a broken channel (billing, auth, rate limit) is the owner's problem, not the user's:
        // the code still leaves by SMS, but the reason is carried up instead of being swallowed
        if (CHANNEL_BROKEN.has(wa.kind)) {
          const smsOk = smsConfigured() && await sendSms(phone, smsTemplates.verify(code), fetchImpl);
          if (smsOk) return { delivered: true, channel: 'sms', fallback: true, tried, channelBroken: wa.kind, alerts: wallet.alerts() };
          tried.push({ channel: 'sms', failed: true });
          return { delivered: false, channel: null, fallback: false, tried, channelBroken: wa.kind, alerts: wallet.alerts() };
        }
        continue;
      }
      if (!smsConfigured()) { tried.push({ channel, skipped: 'not_configured' }); continue; }
      if (await sendSms(phone, smsTemplates.verify(code), fetchImpl)) {
        return { delivered: true, channel: 'sms', fallback: whatsappFailed, tried, alerts: wallet.alerts() };
      }
      tried.push({ channel, failed: true });
    }
    return { delivered: false, channel: null, fallback: false, tried, alerts: wallet.alerts() };
  }

  return {
    preferred,
    whatsappConfigured,
    smsConfigured,
    configured: () => whatsappConfigured() || smsConfigured(),
    sendCode,
    sendSmsOnly,
    confirmDelivery,
    pendingFallback: pendingCount,
    wallet,
    unconfirmedFallbackMs: Number(cfg.SOUQ_OTP_UNCONFIRMED_FALLBACK_MS) || 60000,
  };
}

export const messenger = createMessenger(process.env);
