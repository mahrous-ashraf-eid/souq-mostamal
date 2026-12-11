// Round 6: owner CSV export. Needs server on BASE with the seed.
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port asserts against whatever answers
// on it, and a green number then belongs to a stranger. The harness always sets BASE to the server it
// booted; a missing BASE means this file was run by hand without one.
if (!B) { console.error('tests/export.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
let f = 0;
// Converted to the suite's assertion helper: it printed its assertions line by line and stated no number,
// so the harness measured a floor of zero and a lost assertion moved nothing. The lines are unchanged; the
// count now comes from the same call that decided each one, and test/suite.json carries the floor.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const post = (p, b, t) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: JSON.stringify(b) }).then(r => r.json());
const adm = (await post('/api/auth/login', { phone: '01000000000', pin: '0000' })).token;
const usr = (await post('/api/auth/login', { phone: '01110000001', pin: '1234' })).token;
const g = (p, t) => fetch(B + p, { headers: t ? { Authorization: 'Bearer ' + t } : {} });
ok('anonymous refused', (await g('/api/admin/export/users.csv')).status === 401);
ok('non-admin refused', (await g('/api/admin/export/users.csv', usr)).status === 403);
ok('unknown export 404', (await g('/api/admin/export/pins.csv', adm)).status === 404);
const r = await g('/api/admin/export/users.csv', adm); const t = await r.text();
ok('users csv ok', r.status === 200 && /text\/csv/.test(r.headers.get('content-type')) && t.includes('name'));
ok('no phone/pin columns', !/phone|pin|token/i.test(t.split('\r\n')[0]));
const l = await g('/api/admin/export/listings.csv', adm); ok('listings csv has rows', (await l.text()).split('\r\n').length > 5);
// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
