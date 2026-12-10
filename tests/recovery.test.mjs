// Account recovery tests. Run with the server up: BASE=http://localhost:3700 node tests/recovery.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/recovery.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let pass = 0, fail = 0; const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };
const phone = '0151' + String(Date.now()).slice(-7);
const reg = await call('/api/auth/register', 'POST', { name: 'مستخدم استرجاع', phone, pin: '482916' , code: await codeFor(phone) });
ok('register 201', reg.s === 201); ok('recovery code returned once', /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(reg.j.recovery_code || ''));
const tok = reg.j.token;
// unknown phone looks the same as a known one
const k = await call('/api/auth/recover/start', 'POST', { phone }); const u = await call('/api/auth/recover/start', 'POST', { phone: '01599999999' });
ok('start same shape known/unknown', k.s === 200 && u.s === 200 && Object.keys(k.j).join() === Object.keys(u.j).join());
// wrong code x5 then locked even with the right code
for (let i = 0; i < 5; i++) await call('/api/auth/recover/confirm', 'POST', { phone, code: '000001', new_pin: '735192' });
const locked = await call('/api/auth/recover/confirm', 'POST', { phone, code: k.j.demo_code, new_pin: '735192' });
ok('5 wrong codes lock this code', locked.s === 429 || locked.s === 400, JSON.stringify(locked));
// fresh code works, old sessions die, old pin dead
const k2 = await call('/api/auth/recover/start', 'POST', { phone });
const weak = await call('/api/auth/recover/confirm', 'POST', { phone, code: k2.j.demo_code, new_pin: '111111' }); ok('weak new pin refused', weak.s === 400);
const good = await call('/api/auth/recover/confirm', 'POST', { phone, code: k2.j.demo_code, new_pin: '735192' }); ok('reset works', good.s === 200, JSON.stringify(good));
ok('old session signed out', (await call('/api/me', 'GET', null, tok)).s === 401);
ok('old pin dead', (await call('/api/auth/login', 'POST', { phone, pin: '482916' })).s === 401);
const lg = await call('/api/auth/login', 'POST', { phone, pin: '735192' }); ok('new pin works', lg.s === 200);
ok('code is single-use', (await call('/api/auth/recover/confirm', 'POST', { phone, code: k2.j.demo_code, new_pin: '846213' })).s === 400);
// recovery code route (lost phone), single use, rotates
const rc0 = (await call('/api/me/recovery-code', 'POST', { pin: '735192' }, lg.j.token)); ok('recovery code needs pin', (await call('/api/me/recovery-code', 'POST', { pin: '000000' }, lg.j.token)).s === 403);
const r1 = await call('/api/auth/recover/confirm', 'POST', { phone, recovery_code: rc0.j.recovery_code.toLowerCase(), new_pin: '846213' }); ok('recovery code works', r1.s === 200 && r1.j.new_recovery_code, JSON.stringify(r1));
ok('recovery code single use', (await call('/api/auth/recover/confirm', 'POST', { phone, recovery_code: rc0.j.recovery_code, new_pin: '957324' })).s === 400);
// admin cannot be recovered by the on-screen code
const a = await call('/api/auth/recover/start', 'POST', { phone: '01000000000' });
const ac = await call('/api/auth/recover/confirm', 'POST', { phone: '01000000000', code: a.j.demo_code, new_pin: '735192' }); ok('admin cannot use sms-style code', ac.s === 400);
ok('admin pin untouched', (await call('/api/auth/login', 'POST', { phone: '01000000000', pin: '0000' })).s === 200);
// change pin
const l2 = await call('/api/auth/login', 'POST', { phone, pin: '846213' }); const l3 = await call('/api/auth/login', 'POST', { phone, pin: '846213' });
ok('change pin wrong old', (await call('/api/me/pin', 'POST', { old_pin: '000000', new_pin: '735192' }, l2.j.token)).s === 403);
ok('change pin ok', (await call('/api/me/pin', 'POST', { old_pin: '846213', new_pin: '735192' }, l2.j.token)).s === 200);
ok('other session revoked, this kept', (await call('/api/me', 'GET', null, l3.j.token)).s === 401 && (await call('/api/me', 'GET', null, l2.j.token)).s === 200);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
console.log(`recovery: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
