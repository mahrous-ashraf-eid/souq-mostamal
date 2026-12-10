// Round 10: own-data export and account deletion.
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port asserts against whatever answers
// on it, and a green number then belongs to a stranger. The harness always sets BASE to the server it
// booted; a missing BASE means this file was run by hand without one.
if (!B) { console.error('tests/account.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let f = 0;
// Converted to the suite's assertion helper: it printed its assertions line by line and stated no number,
// so the harness measured a floor of zero and a lost assertion moved nothing. The lines are unchanged; the
// count now comes from the same call that decided each one, and test/suite.json carries the floor.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const call = async (p, t, m = 'GET', b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = null; } return { s: r.status, j, t: tx }; };
// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => { const r = await call('/api/auth/otp/start', null, 'POST', { phone }); return (r && (r.j?.demo_code ?? r.data?.demo_code)) || null; };
const phone = '01255' + String(Date.now()).slice(-6);
const reg = await call('/api/auth/register', null, 'POST', { name: 'مستخدم اختبار', phone, pin: '246810', governorate: 'القاهرة' , code: await codeFor(phone) });
const tok = reg.j.token; ok('registered', !!tok, reg.t);
const cat = (await call('/api/meta')).j.categories[0].id;
const l = await call('/api/listings', tok, 'POST', { title: 'سلعة للمسح', price: 500, category_id: cat, condition: 'جيد', governorate: 'القاهرة', description: 'اختبار' });
const ex = await call('/api/me/export', tok); ok('export works', ex.s === 200 && ex.j.listings.length === 1);
ok('export has no pin/hash', !/"pin"|recovery_hash|reset_hash|s1:/.test(ex.t));
ok('anonymous export refused', (await call('/api/me/export')).s === 401);
ok('delete needs right pin', (await call('/api/me/delete', tok, 'POST', { pin: '000000' })).s === 403);
ok('admin cannot self-delete', (await call('/api/me/delete', (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token, 'POST', { pin: '0000' })).s === 400);
ok('delete works', (await call('/api/me/delete', tok, 'POST', { pin: '246810' })).s === 200);
ok('old token dead', (await call('/api/me', tok)).s === 401);
ok('cannot log in again', (await call('/api/auth/login', null, 'POST', { phone, pin: '246810' })).s >= 400);
const pub = await call('/api/listings'); ok('listing no longer public', !(pub.j.listings || []).some(x => x.id === l.j.id));
ok('phone is not kept', !JSON.stringify((await call('/api/users/' + reg.j.user.id + '/ratings')).j).includes(phone));
// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
