// Refresh tokens: one sign-in per device, rotation on every use, reuse detection, and no token
// that never expires.
//   node test/with-server.cjs tests/refresh.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/refresh.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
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
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };
let seq = 0;
const phone = () => '0128' + String(Date.now() + (seq++)).slice(-7);
async function newUser(deviceId) {
  const p = phone();
  const r = await call('/api/auth/register', 'POST', { name: 'مستخدم تجربة', phone: p, pin: '492137', device_id: deviceId , code: await codeFor(p) });
  if (r.s !== 200 && r.s !== 201) throw new Error('register failed ' + r.s + ' ' + JSON.stringify(r.j));
  const l = await call('/api/auth/login', 'POST', { phone: p, pin: '492137', device_id: deviceId });
  if (l.s !== 200) throw new Error('login failed ' + l.s + ' ' + JSON.stringify(l.j));
  return { ...l.j, phone: p };
}

// 1) sign-in hands out a short access token and a long, but finite, refresh token
{
  const s = await newUser('phone-a');
  ok('login returns a refresh token', typeof s.refresh_token === 'string' && s.refresh_token.length >= 64, JSON.stringify(s.refresh_token));
  ok('access token is short-lived', s.access_expires_in > 0 && s.access_expires_in <= 3600, String(s.access_expires_in));
  ok('refresh token lasts one year and is not eternal', s.refresh_expires_in === 365 * 86400, String(s.refresh_expires_in));
  ok('the refresh token is not the access token', s.refresh_token !== s.token);

  // 2) rotation: a new pair comes back and it is different
  const r1 = await call('/api/auth/refresh', 'POST', { refresh_token: s.refresh_token });
  ok('refresh succeeds', r1.s === 200, JSON.stringify(r1.j));
  ok('refresh returns a new access token', r1.j && r1.j.token && r1.j.token !== s.token);
  ok('refresh returns a new refresh token', r1.j && r1.j.refresh_token && r1.j.refresh_token !== s.refresh_token);
  ok('the new access token works', (await call('/api/me', 'GET', null, r1.j.token)).s === 200);

  // 3) reuse of the burned token is treated as theft: family revoked, sessions dropped
  const reuse = await call('/api/auth/refresh', 'POST', { refresh_token: s.refresh_token });
  ok('reusing a rotated token is refused', reuse.s === 401 && reuse.j.error === 'refresh_reused', JSON.stringify(reuse.j));
  const afterReuse = await call('/api/auth/refresh', 'POST', { refresh_token: r1.j.refresh_token });
  ok('the live token of that family is dead too', afterReuse.s === 401 && afterReuse.j.error === 'refresh_revoked', JSON.stringify(afterReuse.j));
  ok('sessions were dropped on reuse', (await call('/api/me', 'GET', null, r1.j.token)).s === 401);

  // 4) an unknown token is refused without saying why it is unknown
  const bogus = await call('/api/auth/refresh', 'POST', { refresh_token: 'a'.repeat(64) });
  ok('unknown token refused', bogus.s === 401 && bogus.j.error === 'invalid_refresh_token');
  ok('missing token refused', (await call('/api/auth/refresh', 'POST', {})).s === 400);
}

// 5) sign out this device kills its refresh token
{
  const s = await newUser('phone-b');
  ok('logout ok', (await call('/api/auth/logout', 'POST', { refresh_token: s.refresh_token }, s.token)).s === 200);
  const r = await call('/api/auth/refresh', 'POST', { refresh_token: s.refresh_token });
  ok('a signed-out device cannot refresh', r.s === 401 && r.j.error === 'refresh_revoked', JSON.stringify(r.j));
}

// 6) sign out everywhere, and the per-device list
{
  const s1 = await newUser('phone-c');
  const s2 = await call('/api/auth/login', 'POST', { phone: s1.phone, pin: '492137', device_id: 'tablet-c' });
  ok('second device signs in', s2.s === 200 && !!s2.j.refresh_token);
  const list = await call('/api/auth/devices', 'GET', null, s1.token);
  ok('device list shows both devices', list.s === 200 && list.j.devices.length === 2, JSON.stringify(list.j));
  ok('device ids are the ones sent', list.j.devices.map((d) => d.device_id).sort().join(',') === 'phone-c,tablet-c', JSON.stringify(list.j.devices));

  const one = await call('/api/auth/devices/tablet-c', 'DELETE', null, s1.token);
  ok('one device can be cancelled', one.s === 200 && one.j.revoked_tokens === 1, JSON.stringify(one.j));
  ok('the cancelled device cannot refresh', (await call('/api/auth/refresh', 'POST', { refresh_token: s2.j.refresh_token })).s === 401);
  ok('the other device still can', (await call('/api/auth/refresh', 'POST', { refresh_token: s1.refresh_token })).s === 200);

  const all = await call('/api/auth/logout-all', 'POST', {}, s1.token);
  ok('logout-all reports what it ended', all.s === 200 && all.j.revoked_tokens >= 1, JSON.stringify(all.j));
  ok('after logout-all the access token is dead', (await call('/api/me', 'GET', null, s1.token)).s === 401);
}

// 7) the code sign-in path issues the same pair
{
  const p = phone();
  const start = await call('/api/auth/otp/start', 'POST', { phone: p });
  ok('otp start ok', start.s === 200 && start.j.demo_code, JSON.stringify(start.j));
  const confirm = await call('/api/auth/otp/confirm', 'POST', { phone: p, code: start.j.demo_code, device_id: 'phone-d' });
  ok('otp confirm issues a refresh token', confirm.s === 200 && typeof confirm.j.refresh_token === 'string' && confirm.j.refresh_token.length >= 64, JSON.stringify(confirm.j).slice(0, 120));
  const r = await call('/api/auth/refresh', 'POST', { refresh_token: confirm.j.refresh_token });
  ok('that refresh token rotates', r.s === 200 && !!r.j.refresh_token);
}

console.log(`refresh: ${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
