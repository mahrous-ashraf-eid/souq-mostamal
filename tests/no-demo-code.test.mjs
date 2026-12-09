// The API must never return a sign-in code in its response.
// This starts its own server with SOUQ_DEMO_CODES unset (the default) and reads the real answer.
//   node tests/no-demo-code.test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from './free-port.mjs';

const ROOT = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-nodemo-'));
const port = await freePort();  // the OS picks a free port; a random range collided
const env = {
  ...process.env,
  SOUQ_DB: path.join(dir, 'souq.db'),
  SOUQ_DATA_DIR: path.join(dir, 'data'),
  SOUQ_TEST_HARNESS: '1',
  SOUQ_API_LIMIT: '100000',
  SOUQ_SIGNUP_LIMIT: '10000',
  SOUQ_TERM_LIMIT: '10000',
};
delete env.SOUQ_DEMO_CODES;      // the default is what is under test
delete env.NODE_ENV;

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const base = `http://127.0.0.1:${port}`;
const call = async (p, m = 'GET', b) => {
  const headers = b ? { 'Content-Type': 'application/json' } : {};
  const r = await fetch(base + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};

const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env: { ...env, PORT: String(port) }, stdio: 'ignore' });
const stop = () => { try { server.kill(); } catch { } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/api/listings'); if (r.status > 0) { up = true; break; } } catch { }
    await sleep(250);
  }
  if (!up) { console.log('FAIL server did not start'); process.exit(1); }

  const phone = '0129' + String(Date.now()).slice(-7);

  const start = await call('/api/auth/otp/start', 'POST', { phone });
  ok('otp/start answers', start.s === 200, JSON.stringify(start.j));
  ok('no demo_code in the response', !('demo_code' in (start.j || {})), JSON.stringify(start.j));
  ok('no demo flag in the response', !('demo' in (start.j || {})), JSON.stringify(start.j));
  ok('the body carries no 4-digit code at all', !/\b\d{4}\b/.test(JSON.stringify(start.j || {})), JSON.stringify(start.j));
  ok('delivery is reported honestly', start.j && start.j.delivered === false, JSON.stringify(start.j));

  // the recovery path answers the same way
  const rec = await call('/api/auth/recover/start', 'POST', { phone });
  const recBody = JSON.stringify(rec.j || {});
  ok('recovery start leaks no code', !('demo_code' in (rec.j || {})) && !/\b\d{6}\b/.test(recBody), recBody);

  // and a wrong code still cannot sign in, so nothing can be guessed from the answer
  const confirm = await call('/api/auth/otp/confirm', 'POST', { phone, code: '0000' });
  ok('a guessed code is refused', confirm.s === 400 || confirm.s === 401, JSON.stringify(confirm.j));
} finally {
  stop();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
}

console.log(`no-demo-code: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
