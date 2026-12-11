// Two configuration defaults that decide whether the counters in front of the login form mean anything.
//
// 1. Trust proxy. With a proxy header trusted and no proxy actually in front, the client picks its own
//    req.ip: 34 attempts with 34 spoofed X-Forwarded-For values produced zero 429s. The default is now
//    "trust nothing", so a spoofed header must not move the per-address counter at all.
// 2. Bind address. `app.listen(PORT)` listens on every interface the box has. The default is now
//    loopback, and 0.0.0.0 is an explicit opt-in.
// 3. A trust-proxy value that is neither a hop count nor a named range stops the server at startup
//    instead of being guessed at.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-config-'));
const BASE_ENV = { ...process.env, SOUQ_DATA_DIR: dir, SOUQ_DEMO_CODES: '1', NODE_ENV: 'test' };
delete BASE_ENV.SOUQ_TRUST_PROXY;
delete BASE_ENV.SOUQ_HOST;

const kids = [];
function boot(port, extra = {}) {
  const env = { ...BASE_ENV, PORT: String(port), SOUQ_DB: path.join(dir, `t${port}.db`), ...extra };
  const child = spawn('node', ['--no-warnings', 'server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(child);
  let out = '';
  child.stdout.on('data', (b) => { out += b; });
  child.stderr.on('data', (b) => { out += b; });
  return { child, out: () => out, url: `http://127.0.0.1:${port}` };
}
async function waitUp(base) {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`${base}/api/health`); if (r.ok) return true; } catch { } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const tryConnect = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  s.setTimeout(1500);
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => { s.destroy(); resolve(false); });
  s.once('timeout', () => { s.destroy(); resolve(false); });
});

// a non-loopback IPv4 of this box, so "bound to loopback only" can be measured rather than assumed
const other = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
ok('this box has a non-loopback address to test the bind against', !!other, 'only loopback exists here');

// --- 1. default: a spoofed X-Forwarded-For must not move the counter -----------------------------
const a = boot(3795);
ok('the default-config server starts', await waitUp(a.url), a.out().slice(-400));
const statuses = [];
for (let i = 0; i < 34; i++) {
  const r = await fetch(`${a.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${i + 1}` },
    body: JSON.stringify({ phone: `0119999${String(1000 + i)}`, pin: '0000' }),
  }).catch(() => ({ status: 0 }));
  statuses.push(r.status);
}
ok('34 attempts with 34 spoofed addresses still hit the per-address limit', statuses.includes(429), statuses.join(','));
ok('and the first 30 of them were ordinary wrong-PIN answers', statuses.slice(0, 30).every((s) => s === 401), statuses.slice(0, 30).join(','));
ok('the server says which address it bound', /127\.0\.0\.1/.test(a.out()), a.out().slice(-200));

// --- 2. the bind itself ---------------------------------------------------------------------------
if (other) {
  ok('the default bind is not reachable on the non-loopback address', !(await tryConnect(other.address, 3795)), `${other.address}:3795`);
  const c = boot(3797, { SOUQ_HOST: '0.0.0.0' });
  ok('an explicit SOUQ_HOST=0.0.0.0 server starts', await waitUp(c.url), c.out().slice(-400));
  ok('and that one is reachable on the non-loopback address', await tryConnect(other.address, 3797), `${other.address}:3797`);
}

// --- 3. a trust-proxy value that is not understood stops the server --------------------------------
const b = boot(3796, { SOUQ_TRUST_PROXY: 'yes-please' });
const code = await new Promise((resolve) => { b.child.once('exit', (c2) => resolve(c2)); setTimeout(() => resolve('still running'), 8000); });
ok('an unrecognised SOUQ_TRUST_PROXY refuses to start', code !== 0 && code !== 'still running', String(code));
ok('and says which variable it refused', /SOUQ_TRUST_PROXY/.test(b.out()), b.out().slice(-300));

// --- 4. the accepted values are still accepted ----------------------------------------------------
const d = boot(3798, { SOUQ_TRUST_PROXY: '1' });
ok('SOUQ_TRUST_PROXY=1 (one hop) still starts', await waitUp(d.url), d.out().slice(-400));

for (const k of kids) { try { k.kill('SIGKILL'); } catch { } }
fs.rmSync(dir, { recursive: true, force: true });
gate.report();
