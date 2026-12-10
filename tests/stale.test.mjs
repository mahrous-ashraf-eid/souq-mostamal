// Round 12: stale-listing reminder. Needs the server's DB path in SOUQ_DB (same file the server uses).
import Database from 'better-sqlite3';
// This file writes to the server's own database from a second connection. Without SOUQ_DB it used to
// fall back to /tmp/sq.db, a path other scripts and other runs also use, so two processes could write
// the same file. Refuse rather than guess: the harness always sets SOUQ_DB (test/with-server.cjs).
if (!process.env.SOUQ_DB) {
  console.error('stale.test.mjs needs SOUQ_DB (the server database path). Run it through the harness: node test/with-server.cjs tests/stale.test.mjs');
  process.exit(2);
}
// Converted to the suite's assertion helper: this file printed its assertions line by line and stated no
// number, so the harness measured a floor of zero for it and a lost assertion moved nothing. Through the
// helper the lines are the same, the count comes from the same call that decided each one, and the entry
// carries a floor in test/suite.json.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/stale.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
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
// A number the harness can compare against the stored floor, printed by the helper rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
