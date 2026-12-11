// SMS adapter: the one place that knows how a code leaves the server.
// Nothing is configured by default, so every send reports false and no route may claim delivery.
// The provider is a plain HTTP POST ({to, text, sender}) with a bearer key, so switching between
// SMS Misr, Vodafone, Twilio, Vonage or a small relay is an env change, not a code change.
const URL_ = String(process.env.SOUQ_SMS_PROVIDER_URL || '');
const KEY = String(process.env.SOUQ_SMS_PROVIDER_KEY || '');
const SENDER = String(process.env.SOUQ_SMS_SENDER || '');
const TIMEOUT = Number(process.env.SOUQ_SMS_TIMEOUT_MS || 5000);

export const smsConfigured = () => !!(URL_ && KEY);

export const smsTemplates = {
  verify: (code) => `كود توثيق سوق المستعمل: ${code}`,
  reset: (code) => `كود استرجاع سوق المستعمل: ${code}`,
};

export async function sendSms(phone, text, fetchImpl = fetch) {
  if (!smsConfigured()) return false;
  try {
    const r = await fetchImpl(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ to: String(phone), text: String(text), sender: SENDER }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return !!r.ok;
  } catch { return false; }
}

export const sendVerifyCode = (phone, code) => sendSms(phone, smsTemplates.verify(code));
export const sendResetCode = (phone, code) => sendSms(phone, smsTemplates.reset(code));
