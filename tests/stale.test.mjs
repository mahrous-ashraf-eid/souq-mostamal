// Round 12: stale-listing reminder. Needs the server's DB path in SOUQ_DB (same file the server uses).
import Database from 'better-sqlite3';
const B = process.env.BASE || 'http://localhost:3700'; let f = 0;
const ok = (n, c, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' ' + x)); if (!c) f++; };
const call = async (p, t, m = 'GET', b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) }; };
const seller = (await call('/api/auth/login', null, 'POST', { phone: '01110000001', pin: '1234' })).j.token;
const admin = (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token;
const mine = (await call('/api/my/listings', seller)).j; const id = (mine.listings || mine)[0].id;
const db = new Database(process.env.SOUQ_DB || '/tmp/sq.db');
db.prepare("UPDATE listings SET created_at=datetime('now','-40 days'), stale_notified=0, status='active' WHERE id=?").run(id);
const r = await call('/api/admin/rental-sweep', admin, 'POST'); ok('sweep reminds', r.j.stale_reminded >= 1, JSON.stringify(r.j));
const n = (await call('/api/my/notifications', seller)).j; ok('seller got a stale notice', JSON.stringify(n).includes('بقاله شهر'));
ok('listing is still active', db.prepare('SELECT status FROM listings WHERE id=?').get(id).status === 'active');
ok('no second reminder', (await call('/api/admin/rental-sweep', admin, 'POST')).j.stale_reminded === 0);
await call(`/api/listings/${id}/repost`, seller, 'POST', {}); ok('repost resets the flag', db.prepare('SELECT stale_notified FROM listings WHERE id=?').get(id).stale_notified === 0);
process.exit(f ? 1 : 0);
