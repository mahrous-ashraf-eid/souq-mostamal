const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port asserts against whatever answers
// on it, and a green number then belongs to a stranger. The harness always sets BASE to the server it
// booted; a missing BASE means this file was run by hand without one.
if (!B) { console.error('tests/analytics.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let f = 0;
// Converted to the suite's assertion helper: it printed its assertions line by line and stated no number,
// so the harness measured a floor of zero and a lost assertion moved nothing. The lines are unchanged; the
// count now comes from the same call that decided each one, and test/suite.json carries the floor.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
const adm = (await post('/api/auth/login', { phone: '01000000000', pin: '0000' })).token, usr = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).token;
const g = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} });
ok('anonymous refused', (await g('/api/admin/analytics')).status === 401);
ok('non-admin refused', (await g('/api/admin/analytics', usr)).status === 403);
const r = await g('/api/admin/analytics?days=30', adm); const j = await r.json();
ok('30 daily points x3', r.status === 200 && j.new_listings.length === 30 && j.new_users.length === 30 && j.new_messages.length === 30);
ok('funnel is non-increasing sanity', j.funnel.listings >= j.funnel.sold && j.funnel.listings >= j.funnel.with_chat);
// Three substrings in one regex is not "no personal data": it never looked at keys structurally and
// would pass a payload carrying a phone number under a key called `seller`. So: walk every key, then
// walk every string value for a phone number or an email address.
{
  const badKey = /^(phone|pin|name|email|address|password|token|user_?id|seller_?id|ip|device)$/i;
  const keys = new Set(), strings = [];
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); }
    else if (typeof v === 'string') strings.push(v);
  })(j);
  const leakedKey = [...keys].find((k) => badKey.test(k));
  const leakedValue = strings.find((s) => /(^|\D)01\d{9}(\D|$)/.test(s) || s.includes('@'));
  ok('no personal data in payload', !leakedKey && !leakedValue, `keys=${[...keys].length}${leakedKey ? ' leaked key: ' + leakedKey : ''}${leakedValue ? ' leaked value: ' + leakedValue.slice(0, 40) : ''}`);
}
ok('days is clamped', (await (await g('/api/admin/analytics?days=99999', adm)).json()).days === 90 && (await (await g('/api/admin/analytics?days=abc', adm)).json()).days === 30);
ok('sql in days is harmless', (await g("/api/admin/analytics?days=1;DROP TABLE users", adm)).status === 200);
// moderation queue priority: open reports on the same target come first
// Registration needs the OTP code the app issues first. Without it the call 400s, the token is
// undefined, every report below goes out unauthenticated and the queue comes back empty — which is
// how this test was red without the app being wrong.
const mk = async (name) => {
  const phone = '0125' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  const code = (await post('/api/auth/otp/start', { phone })).demo_code;
  const r = await post('/api/auth/register', { name, phone, pin: '135790', code });
  return r.token;
};
const cats = (await (await g('/api/meta')).json()).categories[0].id;
const sl = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).token;
const mine = (await (await g('/api/my/listings', sl)).json()); const ids = (mine.listings || mine).map(x => x.id);
const rp = async (tok, lid) => fetch(B + '/api/reports', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ listing_id: lid, reason: 'spam' }) });
const t1 = await mk('مبلغ1'), t2 = await mk('مبلغ2');
await rp(t1, ids[1]); await rp(t1, ids[0]); await rp(t2, ids[0]);
const rr = await (await g('/api/admin/reports', adm)).json();
const open = rr.reports.filter(x => x.status === 'open');
ok('reports carry open_count', open.every(x => typeof x.open_count === 'number'));
ok('most-reported target comes first', open.length >= 3 && open[0].open_count >= open[open.length - 1].open_count && open[0].listing_id === ids[0], JSON.stringify(open.map(x => [x.listing_id, x.open_count])));
// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
