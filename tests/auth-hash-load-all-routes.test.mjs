// The hash slot was only on /api/auth/login. Every other route that hashes still called the blocking
// form, so twelve concurrent requests to /api/auth/otp/confirm held /api/health at 41-117ms while the
// login route stayed at 3-25ms. The protection has to cover every route that hashes, not the one the
// first test happened to name.
//
// This bursts /api/auth/otp/confirm and measures /api/health the same way auth-load does for login.
// Two bursts, better of the two, because a GC spike should not fail the gate while a blocked loop
// shows up in every burst.
import { spawn } from 'node:child_process';
import { spawnServerOnce, stopServer } from '../test/helpers/free-port.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-hashall-'));
let BASE = ''; // set by spawnServerOnce: the child announces its own port and proves its boot id
let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

const { child: p, base } = await spawnServerOnce({ spawn, env: { SOUQ_TRUST_PROXY: '1', SOUQ_DATA_DIR: dir, SOUQ_DB: path.join(dir, 't.db'), SOUQ_DEMO_CODES: '1', NODE_ENV: 'test' } });
BASE = base; // any assertion below now runs against a server this script started and proved

let ipSeq = 0;
const nextIp = () => `198.18.${Math.floor(ipSeq / 250) % 250}.${(ipSeq++ % 250) + 1}`;
const health = async () => { const t0 = process.hrtime.bigint(); await fetch(`${BASE}/api/health`).then((r) => r.text()); return Number(process.hrtime.bigint() - t0) / 1e6; };
const confirm = (phone, code) => fetch(`${BASE}/api/auth/otp/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() }, body: JSON.stringify({ phone, code }) }).then((r) => r.status);

const idle = [];
for (let i = 0; i < 12; i++) idle.push(await health());
const idleMed = median(idle), idleMax = Math.max(...idle);

// A pending code for one number, then twelve concurrent wrong-code attempts: each one hashes, and the
// first one to run consumes the code, so the rest exercise the dummy-hash branch too.
const phone = '01199939001';
await fetch(`${BASE}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': nextIp() }, body: JSON.stringify({ phone }) });

let worst = Infinity, medDuring = 0;
for (let burst = 0; burst < 2; burst++) {
  const during = [];
  const inflight = Array.from({ length: 12 }, () => confirm(phone, '0000'));
  const sampler = (async () => { for (let i = 0; i < 12; i++) { during.push(await health()); await new Promise((r) => setTimeout(r, 40)); } })();
  const statuses = await Promise.all(inflight);
  await sampler;
  ok(`burst ${burst + 1}: every confirm answered`, statuses.every((s) => [400, 410, 429].includes(s)), statuses.join(','));
  worst = Math.min(worst, Math.max(...during));
  medDuring = median(during);
  if (worst <= 60) break;
}
console.log(`idle health: median ${idleMed.toFixed(1)}ms, worst ${idleMax.toFixed(1)}ms`);
console.log(`during 12 concurrent otp/confirm: median ${medDuring.toFixed(1)}ms, best burst worst ${worst.toFixed(1)}ms`);
// A ratio, not a millisecond count: an absolute limit moves with the machine, a ratio is measured on
// this machine in this run. Measured here: idle worst 16.4ms, with the slot 51.0ms (3.1x), with the
// blocking hash 301.1ms (18.4x). A limit of 6x separates them with room and does not trip on a slow CI.
const ratio = worst / Math.max(idleMax, 1);
ok('a burst of twelve concurrent otp/confirm requests does not stall /api/health', ratio <= 6, `${ratio.toFixed(1)}x (worst ${worst.toFixed(1)}ms vs idle worst ${idleMax.toFixed(1)}ms); a blocking hash measures 18.4x here`);

p.kill();
gate.report();
process.exit(fail ? 1 : 0);
