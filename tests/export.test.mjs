// Round 6: owner CSV export. Needs server on BASE with the seed.
const B = process.env.BASE || 'http://localhost:3700'; let f = 0;
const ok = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) f++; };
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
process.exit(f ? 1 : 0);
