// Phone + 4-digit code sign-in for the mobile app (additive to PIN login):
// expiry, single use, wrong code, both rate limits, a new account, an existing account,
// and no way to tell from the API whether a number is registered.
//   node test/with-server.cjs tests/mobile-otp.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/mobile-otp.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const MOCK = process.env.SOUQ_TEST_SMS_MOCK || '';
const DB = process.env.SOUQ_DB;
const step = (m) => console.log('· ' + m);
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const headers = {};
  if (b !== undefined && b !== null) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(B + p, { method: m, headers, body: b === undefined || b === null ? undefined : JSON.stringify(b) });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => {
  const r = await call('/api/auth/otp/start', 'POST', { phone });
  const demo = r && (r.j?.demo_code ?? r.data?.demo_code);
  if (demo) return demo;
  // the mock provider is the only place the code exists in this suite
  const mock = process.env.SOUQ_TEST_SMS_MOCK;
  if (!mock) return null;
  const sent = await (await fetch(mock + '/sms/last?to=' + phone, { signal: AbortSignal.timeout(4000) })).json();
  const found = String(sent.text || '').match(/[0-9]{4}/);
  return found ? found[0] : null;
};
let seq = 0;
const phone = () => '0127' + String(Date.now() + (seq++)).slice(-7);
const codeOf = (text) => (String(text).match(/\d{4}/) || [''])[0];
const lastCode = async (to) => {
  if (!MOCK) return '';
  const r = await fetch(`${MOCK}/sms/last?to=${to}`, { signal: AbortSignal.timeout(4000) });
  return codeOf((await r.json()).text);
};

// ---------- 1) a code for a number with no account ----------
step('new number');
const fresh = phone();
const s1 = await call('/api/auth/otp/start', 'POST', { phone: fresh });
ok('otp/start accepts a number with no account', s1.s === 200 && s1.j.ok === true, JSON.stringify(s1.j));
ok('the SMS reports as delivered', s1.j.delivered === true, JSON.stringify(s1.j));
ok('the code lives 10 minutes', s1.j.expires_in_seconds === 600, JSON.stringify(s1.j));
ok('no demo code while the provider is the source', s1.j.demo_code === undefined, JSON.stringify(s1.j));
const freshCode = await lastCode(fresh);
ok('the provider got a 4-digit code', /^\d{4}$/.test(freshCode), freshCode);

step('wrong code');
const bad = await call('/api/auth/otp/confirm', 'POST', { phone: fresh, code: freshCode === '1234' ? '9999' : '1234' });
ok('a wrong code is refused', bad.s === 400, bad.s + ' ' + JSON.stringify(bad.j));

step('first confirm creates the account');
const c1 = await call('/api/auth/otp/confirm', 'POST', { phone: fresh, code: freshCode });
ok('the right code signs in', c1.s === 200 && typeof c1.j.token === 'string', JSON.stringify(c1.j));
ok('the new account has no name yet (the app asks next)', c1.j.user && c1.j.user.name === '', JSON.stringify(c1.j.user && c1.j.user.name));
ok('the phone counts as verified after the code', c1.j.user && c1.j.user.verified === true, JSON.stringify(c1.j.user && c1.j.user.verified));
ok('no admin flag on an account made by code', c1.j.user && c1.j.user.is_admin === false, JSON.stringify(c1.j.user && c1.j.user.is_admin));
const me1 = await call('/api/me', 'GET', null, c1.j.token);
ok('the token works as a session', me1.s === 200 && me1.j.id === c1.j.user.id, me1.s);
ok('the account cannot be entered with a PIN yet', (await call('/api/auth/login', 'POST', { phone: fresh, pin: '482916' })).s === 401);

step('same shape as /api/auth/login');
const pinPhone = phone();
const reg = await call('/api/auth/register', 'POST', { name: 'بائع بالبين', phone: pinPhone, pin: '482916' , code: await codeFor(pinPhone) });
const pinLogin = await call('/api/auth/login', 'POST', { phone: pinPhone, pin: '482916' });
ok('register made the PIN account', reg.s === 201 && pinLogin.s === 200, reg.s + '/' + pinLogin.s);
const k = (o) => Object.keys(o || {}).sort().join(',');
ok('session top-level shape matches PIN login', k(c1.j) === k(pinLogin.j), k(c1.j) + ' vs ' + k(pinLogin.j));
ok('user object shape matches PIN login', k(c1.j.user) === k(pinLogin.j.user), k(c1.j.user) + ' vs ' + k(pinLogin.j.user));

step('single use');
const replay = await call('/api/auth/otp/confirm', 'POST', { phone: fresh, code: freshCode });
ok('a used code cannot be replayed', replay.s === 400, replay.s + ' ' + JSON.stringify(replay.j));

// ---------- 2) an existing account keeps its identity ----------
step('existing account');
const s2 = await call('/api/auth/otp/start', 'POST', { phone: pinPhone });
const pinCode = await lastCode(pinPhone);
ok('otp/start works for a registered number too', s2.s === 200 && /^\d{4}$/.test(pinCode), s2.s + ' ' + pinCode);
const c2 = await call('/api/auth/otp/confirm', 'POST', { phone: pinPhone, code: pinCode });
ok('the code signs in to the existing account', c2.s === 200 && c2.j.user.id === pinLogin.j.user.id, JSON.stringify(c2.j && c2.j.user && c2.j.user.id));
ok('the existing name is kept', c2.j.user && c2.j.user.name === 'بائع بالبين', JSON.stringify(c2.j.user && c2.j.user.name));
ok('PIN login still works afterwards', (await call('/api/auth/login', 'POST', { phone: pinPhone, pin: '482916' })).s === 200);

// ---------- 3) no account enumeration ----------
step('enumeration');
const unknownStart = await call('/api/auth/otp/start', 'POST', { phone: phone() });
const knownStart = await call('/api/auth/otp/start', 'POST', { phone: pinPhone });
ok('known and unknown numbers get the same status', unknownStart.s === knownStart.s, unknownStart.s + ' vs ' + knownStart.s);
ok('known and unknown numbers get the same fields', k(unknownStart.j) === k(knownStart.j), k(unknownStart.j) + ' vs ' + k(knownStart.j));
const { demo_code: _a, ...u1 } = unknownStart.j; const { demo_code: _b, ...u2 } = knownStart.j;
ok('known and unknown numbers get the same values', JSON.stringify(u1) === JSON.stringify(u2), JSON.stringify(u1) + ' vs ' + JSON.stringify(u2));

// ---------- 4) expiry ----------
step('expiry');
const expPhone = phone();
await call('/api/auth/otp/start', 'POST', { phone: expPhone });
const expCode = await lastCode(expPhone);
const Sqlite = DB ? (await import('better-sqlite3')).default : null;
const db = Sqlite ? new Sqlite(DB) : null;
ok('the test can reach the throwaway database to age the code', !!db);
if (db) db.prepare('UPDATE login_otps SET expires_at=? WHERE phone=?').run(Date.now() - 1000, expPhone);
const expired = await call('/api/auth/otp/confirm', 'POST', { phone: expPhone, code: expCode });
ok('an expired code is refused with 410', expired.s === 410, expired.s + ' ' + JSON.stringify(expired.j));
if (db) ok('an expired code row is removed', !db.prepare('SELECT 1 FROM login_otps WHERE phone=?').get(expPhone));

// ---------- 5) wrong guesses ----------
step('wrong guesses');
const brutePhone = phone();
await call('/api/auth/otp/start', 'POST', { phone: brutePhone });
const bruteCode = await lastCode(brutePhone);
const wrongCode = (i) => String((Number(bruteCode) + i) % 10000).padStart(4, '0');
const statuses = [];
for (let i = 1; i <= 5; i++) statuses.push((await call('/api/auth/otp/confirm', 'POST', { phone: brutePhone, code: wrongCode(i) })).s);
ok('five wrong codes are refused', statuses.every((s) => s === 400), JSON.stringify(statuses));
const sixth = await call('/api/auth/otp/confirm', 'POST', { phone: brutePhone, code: wrongCode(6) });
ok('the sixth guess in a minute is throttled', sixth.s === 429, sixth.s);
const afterFlood = await call('/api/auth/otp/confirm', 'POST', { phone: brutePhone, code: bruteCode });
ok('the right code does not survive the guessing', afterFlood.s === 429 || afterFlood.s === 400, afterFlood.s);
if (db) ok('the burned code row is gone', !db.prepare('SELECT 1 FROM login_otps WHERE phone=?').get(brutePhone));

// ---------- 6) asking for codes ----------
step('code requests');
const floodPhone = phone();
const asked = [];
for (let i = 0; i < 4; i++) asked.push((await call('/api/auth/otp/start', 'POST', { phone: floodPhone })).s);
ok('three codes per number per 10 minutes, then 429', asked.slice(0, 3).every((s) => s === 200) && asked[3] === 429, JSON.stringify(asked));

step('bad input');
ok('a number that is not an Egyptian mobile is refused', (await call('/api/auth/otp/start', 'POST', { phone: '12345' })).s === 400);
ok('a missing code is refused', (await call('/api/auth/otp/confirm', 'POST', { phone: fresh })).s === 400);
ok('a code for another number does not work', (await call('/api/auth/otp/confirm', 'POST', { phone: phone(), code: '1234' })).s === 400);

// ---------- 7) the name the app asks for after the first sign-in ----------
step('name');
const named = await call('/api/me', 'PUT', { name: 'محمود الجديد' }, c1.j.token);
ok('a new account can set its name', named.s === 200 && named.j.name === 'محمود الجديد', JSON.stringify(named.j));
ok('a one-letter name is refused', (await call('/api/me', 'PUT', { name: 'م' }, c1.j.token)).s === 400);
const webToggle = await call('/api/me', 'PUT', { hide_activity: true }, c1.j.token);
ok('the web toggle alone still works', webToggle.s === 200 && webToggle.j.hide_activity === true, JSON.stringify(webToggle.j));

if (db) db.close();
console.log(`\notp: ${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
