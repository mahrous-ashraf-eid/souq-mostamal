// Every admin route leaves an audit row, and an admin with a second factor cannot get a session
// from a PIN or a code alone.
//   node test/with-server.cjs tests/admin-audit-2fa.test.mjs
import { codeFor, stepAt, verify, generateSecret } from '../server/totp.js';

// A code is accepted once. The harness opens the drift window (SOUQ_TOTP_WINDOW=5), so the test can
// walk forward one step per use instead of sleeping 30 seconds for the next window.
let stepOffset = 0;
const nextCode = (secret) => codeFor(secret, stepAt() + ++stepOffset);

const B = process.env.BASE;

// Required, never a fallback: a test that defaults to a fixed port will happily assert

// against whatever else answers on it, and a green number then belongs to a stranger. The harness

// always sets BASE to the server it booted, so a missing BASE means this file was run by hand

// without one - say so and stop rather than guess.

if (!B) { console.error('tests/admin-audit-2fa.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};

const admin = await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
ok('admin signs in with the PIN', !!admin.j?.token, JSON.stringify(admin.j).slice(0, 120));
const A = admin.j.token;

// ---------- 1) the audit covers the admin routes ----------
const before = (await call('/api/admin/audit', 'GET', null, A)).j.log.length;
await call('/api/admin/stats', 'GET', null, A);
await call('/api/admin/listings', 'GET', null, A);
await call('/api/admin/users', 'GET', null, A);
await call('/api/admin/settings', 'POST', { announcement: 'اختبار السجل' }, A);
await call('/api/admin/reports', 'GET', null, A);
const after = (await call('/api/admin/audit', 'GET', null, A)).j.log;
ok('each admin call adds a row', after.length >= before + 5, `${before} -> ${after.length}`);
const actions = after.map((r) => r.action);
ok('the action names the method and the route', actions.some((a) => a === 'GET /api/admin/stats') && actions.some((a) => a === 'POST /api/admin/settings'), JSON.stringify(actions.slice(0, 6)));
const settingsRow = after.find((r) => r.action === 'POST /api/admin/settings');
ok('the row carries the admin and the answer', !!settingsRow && settingsRow.admin_id > 0 && /"status":200/.test(settingsRow.detail), settingsRow && settingsRow.detail);
ok('the body is kept for the write', /اختبار السجل/.test(settingsRow?.detail || ''), settingsRow?.detail);

// a row for a route with an id keeps the id
const target = (await call('/api/admin/listings', 'GET', null, A)).j.listings?.[0] || (await call('/api/admin/listings', 'GET', null, A)).j[0];
if (target && target.id) {
  await call(`/api/admin/listings/${target.id}/status`, 'POST', { status: 'active' }, A);
  const rows = (await call('/api/admin/audit', 'GET', null, A)).j.log;
  const row = rows.find((r) => r.action === `POST /api/admin/listings/${target.id}/status`);
  ok('the target id is recorded', !!row && Number(row.target_id) === Number(target.id), JSON.stringify(row));
} else {
  ok('the target id is recorded', false, 'no listing to target');
}

// ---------- 2) a non-admin is refused before anything is written ----------
const stranger = (await call('/api/auth/register', 'POST', { name: 'غريب', phone: '01000000123', pin: '482916', code: (await call('/api/auth/otp/start', 'POST', { phone: '01000000123' })).j.demo_code })).j;
const denied = await call('/api/admin/stats', 'GET', null, stranger.token);
ok('a normal user is refused', denied.s === 403, denied.s);
const rowsForStranger = (await call('/api/admin/audit', 'GET', null, A)).j.log.filter((r) => r.admin_id === stranger.user?.id);
ok('a refused caller leaves no audit row', rowsForStranger.length === 0, rowsForStranger.length);

// ---------- 3) enrolment ----------
const setup = await call('/api/admin/2fa/setup', 'POST', null, A);
ok('setup returns a secret and an otpauth url', !!setup.j?.secret && /^otpauth:\/\/totp\//.test(setup.j?.otpauth_url || ''), JSON.stringify(setup.j).slice(0, 120));
const secret = setup.j.secret;
const wrongEnable = await call('/api/admin/2fa/enable', 'POST', { code: '000000' }, A);
ok('a wrong code does not enable it', wrongEnable.s === 400, wrongEnable.s);
const enable = await call('/api/admin/2fa/enable', 'POST', { code: codeFor(secret) }, A);
ok('the code from the authenticator enables it', enable.s === 200 && enable.j?.two_factor === true, JSON.stringify(enable.j));

// enrolling closes the sessions that were open before it: the old token is dead
const stale = await call('/api/admin/stats', 'GET', null, A);
ok('the session open before enrolling is closed', stale.s === 401, stale.s);
const staleRefresh = await call('/api/auth/refresh', 'POST', { refresh_token: admin.j.refresh_token });
ok('its refresh token is revoked too', staleRefresh.s === 401, staleRefresh.s);

// ---------- 4) login now needs the second factor ----------
const login2 = await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
ok('the PIN alone returns a challenge, not a session', login2.j?.two_factor_required === true && !!login2.j?.challenge && !login2.j?.token, JSON.stringify(login2.j));
const wrong2fa = await call('/api/auth/2fa', 'POST', { challenge: login2.j.challenge, code: '000000' });
ok('a wrong code is refused', wrong2fa.s === 401, wrong2fa.s);
const code = nextCode(secret);
const good2fa = await call('/api/auth/2fa', 'POST', { challenge: login2.j.challenge, code });
ok('the right code returns a session', !!good2fa.j?.token && good2fa.j?.user?.is_admin === true, JSON.stringify(good2fa.j).slice(0, 120));
const replay = await call('/api/auth/2fa', 'POST', { challenge: login2.j.challenge, code });
ok('the challenge is single use', replay.s === 401, replay.s);

// the same code cannot be used again on a fresh challenge either
const login3 = await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
const reuse = await call('/api/auth/2fa', 'POST', { challenge: login3.j.challenge, code });
ok('a code cannot be replayed on a new challenge', reuse.s === 401, reuse.s);

// ---------- 5) the code sign-in path is not a way round it ----------
const otpStart = await call('/api/auth/otp/start', 'POST', { phone: '01000000000' });
const viaCode = await call('/api/auth/otp/confirm', 'POST', { phone: '01000000000', code: otpStart.j.demo_code });
ok('the code sign-in also demands the second factor', viaCode.j?.two_factor_required === true && !viaCode.j?.token, JSON.stringify(viaCode.j));

// ---------- 6) turning it off needs a live code ----------
const off = await call('/api/admin/2fa/disable', 'POST', { code: nextCode(secret) }, good2fa.j.token);
ok('disabling needs a valid code', off.s === 200 && off.j?.two_factor === false, JSON.stringify(off.j));
const plain = await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' });
ok('after disabling, the PIN alone signs in again', !!plain.j?.token, JSON.stringify(plain.j).slice(0, 100));

// ---------- 7) the code shape is checked, not just the digits ----------
// Every assertion above sends a 6-digit code, so the branch that rejects a wrong-length code was
// never entered: mutating `return { ok: false }` to `return { ok: true }` in server/totp.js:61
// left the whole suite green and let `POST /api/auth/2fa` with the code "1" return an admin token.
// These five enter that branch. Mutation score on the file went 72.50% -> 82.50% with them, and
// that mutant is now killed.
{
  const s2 = generateSecret();
  ok('a 1-character code is refused', verify(s2, '1').ok === false);
  ok('a 7-digit code is refused', verify(s2, '1234567').ok === false);
  ok('an empty secret is refused', verify('', '123456').ok === false);
  ok('the previous step is accepted', verify(s2, codeFor(s2, stepAt() - 1)).ok === true);
  ok('the next step is accepted', verify(s2, codeFor(s2, stepAt() + 1)).ok === true);
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
