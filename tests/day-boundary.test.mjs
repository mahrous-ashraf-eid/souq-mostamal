// «اليوم» في السوق = يوم القاهرة مش UTC. ساعة مجمّدة 2026-07-10T21:30Z = 00:30 يوم 11 يوليو بالقاهرة (صيفي).
// إيجار يومي بدأ 2026-07-09 لمدة يوم = ينتهي 2026-07-10. بالقاهرة انتهى (النهارده 07-11) فلازم تتبعت تذكرة. قبل الإصلاح (UTC) ماكانتش بتتبعت.
// سيرفر خاص بورت 4703 وداتا مؤقتة.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawnServerOnce } from '../test/helpers/free-port.mjs';
import { fileURLToPath } from 'node:url'; import Database from 'better-sqlite3';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-day-')); const DB = path.join(dir, 's.db');
let B = ''; let f = 0; // set by spawnServerOnce: a free port, and the boot id proves the child answered
let p = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it
const { child: srv, base: dayBase } = await spawnServerOnce({ spawn, cwd: ROOT, nodeArgs: ['-r', './tests/fake-clock.cjs'], env: { SOUQ_DB: DB, FAKE_NOW: '2026-07-10T21:30:00Z', TZ: 'UTC' } });
B = dayBase;
const call = async (p, t, m = 'GET', b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
try {
  const admin = (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token;
  const db = new Database(DB);
  const l = db.prepare("SELECT id, user_id FROM listings WHERE user_id IS NOT NULL LIMIT 1").get();
  db.prepare("UPDATE listings SET status='rented', listing_type='rent', rent_period='day' WHERE id=?").run(l.id);
  db.prepare("INSERT INTO rent_requests(listing_id, renter_id, start_date, periods, total, status, end_reminded) VALUES (?,?,?,?,?,?,0)").run(l.id, l.user_id, '2026-07-09', 1, 100, 'accepted');
  const r = await call('/api/admin/rental-sweep', admin, 'POST');
  ok('rental that ended 2026-07-10 is reminded at 00:30 Cairo on 07-11', r.j && r.j.reminded >= 1, JSON.stringify(r));
  db.close();
} finally { srv.kill(); await new Promise(r => setTimeout(r, 700)); fs.rmSync(dir, { recursive: true, force: true }); }
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it
// ran is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
gate.report();
process.exit(f ? 1 : 0);
