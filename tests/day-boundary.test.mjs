// «اليوم» في السوق = يوم القاهرة مش UTC. ساعة مجمّدة 2026-07-10T21:30Z = 00:30 يوم 11 يوليو بالقاهرة (صيفي).
// إيجار يومي بدأ 2026-07-09 لمدة يوم = ينتهي 2026-07-10. بالقاهرة انتهى (النهارده 07-11) فلازم تتبعت تذكرة. قبل الإصلاح (UTC) ماكانتش بتتبعت.
// سيرفر خاص بورت 4703 وداتا مؤقتة.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url'; import Database from 'better-sqlite3';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-day-')); const DB = path.join(dir, 's.db');
const PORT = 4703, B = 'http://127.0.0.1:' + PORT; let f = 0;
const ok = (n, c, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' ' + x)); if (!c) f++; };
const srv = spawn(process.execPath, ['--no-warnings', '-r', './tests/fake-clock.cjs', 'server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(PORT), SOUQ_DB: DB, FAKE_NOW: '2026-07-10T21:30:00Z', TZ: 'UTC' } });
const call = async (p, t, m = 'GET', b) => { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
try {
  for (let i = 0; i < 60; i++) { try { await fetch(B + '/'); break; } catch { await new Promise(r => setTimeout(r, 300)); } }
  const admin = (await call('/api/auth/login', null, 'POST', { phone: '01000000000', pin: '0000' })).j.token;
  const db = new Database(DB);
  const l = db.prepare("SELECT id, user_id FROM listings WHERE user_id IS NOT NULL LIMIT 1").get();
  db.prepare("UPDATE listings SET status='rented', listing_type='rent', rent_period='day' WHERE id=?").run(l.id);
  db.prepare("INSERT INTO rent_requests(listing_id, renter_id, start_date, periods, total, status, end_reminded) VALUES (?,?,?,?,?,?,0)").run(l.id, l.user_id, '2026-07-09', 1, 100, 'accepted');
  const r = await call('/api/admin/rental-sweep', admin, 'POST');
  ok('rental that ended 2026-07-10 is reminded at 00:30 Cairo on 07-11', r.j && r.j.reminded >= 1, JSON.stringify(r));
  db.close();
} finally { srv.kill(); await new Promise(r => setTimeout(r, 700)); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(f ? 1 : 0);
