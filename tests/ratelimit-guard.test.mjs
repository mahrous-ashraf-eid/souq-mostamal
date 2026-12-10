// Guard: the test-only rate-limit escape hatch can never weaken a normal server.
//   - SOUQ_TEST_NO_RATELIMIT=1 on its own (inherited env, production shell) -> server refuses to start (fail closed).
//   - A normal start keeps every protection, even when other test variables are inherited.
//   - Only the isolated harness (SOUQ_TEST_HARNESS=1) can switch the limits off.
// Boots throwaway servers on free ports with fresh DBs; touches nothing real.
//   node tests/ratelimit-guard.test.mjs   (standalone, or through test/with-server.cjs)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const holes = []; let total = 0;
// Converted to the suite's assertion helper. Why it could not just take a stored floor: the harness sets an
// unmarked entry's stated count to zero when the script prints its lines, so `assertions: 10` in suite.json
// measured 0 and the entry went red for the wrong reason. Through the helper the printed lines and the
// count come from the same call, and the floor is real.
import gate from '../test/helpers/assert.cjs';
const rec = (n, ok, note = '') => { total++; const good = gate.assertion(n, ok, note !== '' ? ' -> ' + note : ''); if (!good) holes.push(n); };

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const baseEnv = (dir, port, extra = {}) => {
  const env = {
    ...process.env,
    PORT: String(port),
    SOUQ_DB: path.join(dir, 'souq.db'),
    SOUQ_DATA_DIR: path.join(dir, 'data'),
    SOUQ_SIGNUP_LIMIT: '3',
  };
  // the guard controls these two itself, whatever the parent shell exported
  delete env.SOUQ_TEST_NO_RATELIMIT;
  delete env.SOUQ_TEST_HARNESS;
  return Object.assign(env, extra);
};

const seedDb = (env) => {
  const r = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('seed failed: ' + (r.stderr || '').slice(0, 300));
};

const waitUp = async (base, ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(base + '/api/meta'); if (r.status < 500) return true; } catch { }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-rlguard-'));
try {
  // --- case A: the flag without the harness marker must fail closed ---
  for (const [label, extra] of [
    ['flag alone', { SOUQ_TEST_NO_RATELIMIT: '1' }],
    ['flag + NODE_ENV=production', { SOUQ_TEST_NO_RATELIMIT: '1', NODE_ENV: 'production' }],
  ]) {
    const dir = fs.mkdtempSync(path.join(tmp, 'a-'));
    const port = await freePort();
    const env = baseEnv(dir, port, extra);
    // no seed on purpose: the server must refuse before any data work matters
    const srv = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, encoding: 'utf8' });
    let err = '';
    srv.stderr.on('data', (d) => { err += d; });
    const code = await new Promise((resolve) => {
      const t = setTimeout(() => resolve('still-running'), 8000);
      srv.on('exit', (c) => { clearTimeout(t); resolve(c); });
    });
    rec(`server refuses to start with ${label}`, code === 1, `exit=${code}`);
    rec(`refusal message explains why (${label})`, /SOUQ_TEST_NO_RATELIMIT/.test(err), err.trim().slice(0, 80));
    if (code === 'still-running') srv.kill('SIGKILL');
  }

  // --- case B: normal start keeps the limits, even with other test vars inherited ---
  {
    const dir = fs.mkdtempSync(path.join(tmp, 'b-'));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = baseEnv(dir, port, { SOUQ_TERM_LIMIT: '10000' });
    seedDb(env);
    const srv = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
    const up = await waitUp(base, 30000);
    rec('normal server starts', up);
    if (up) {
      const meta = await (await fetch(base + '/api/meta')).json();
      rec('normal server reports rate_limits on', meta.rate_limits === 'on', String(meta.rate_limits));
      let n = 0; const statuses = [];
      for (let i = 0; i < 5; i++) {
        const phone = '013' + String(40000000 + n++).slice(0, 8);
        const r = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'حارس', phone, pin: '482916' }) });
        statuses.push(r.status);
      }
      // sign-up now needs a code, so no account is created here; the counter that matters still runs first
      rec('sign-up limit still blocks the flood (429 after limit 3)', statuses.slice(0, 3).every((s) => s === 400) && statuses.slice(3).every((s) => s === 429), statuses.join(','));
    }
    srv.kill('SIGTERM');
  }

  // --- case C: only the harness marker unlocks test mode ---
  {
    const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = baseEnv(dir, port, { SOUQ_TEST_NO_RATELIMIT: '1', SOUQ_TEST_HARNESS: '1' });
    seedDb(env);
    const srv = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
    const up = await waitUp(base, 30000);
    rec('harness server starts with limits off', up);
    if (up) {
      const meta = await (await fetch(base + '/api/meta')).json();
      rec('harness server reports rate_limits off', meta.rate_limits === 'off', String(meta.rate_limits));
      let n = 0; let ok = 0;
      for (let i = 0; i < 6; i++) {
        const phone = '014' + String(50000000 + n++).slice(0, 8);
        const r = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'حارس', phone, pin: '482916' }) });
        if (r.status === 400) ok++; // a code is required now, so 400 is the pass here; 429 would mean the limit leaked
      }
      rec('harness mode really lifts the limit (6 sign-ups pass)', ok === 6, `${ok}/6`);
    }
    srv.kill('SIGTERM');
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
}

// The number the harness compares against the stored floor, printed by the helper rather than typed.
gate.report();
if (holes.length) { console.error('HOLES: ' + holes.join(' | ')); process.exit(1); }
