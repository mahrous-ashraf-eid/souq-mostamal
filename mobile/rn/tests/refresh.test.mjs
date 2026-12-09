// The app's session has to survive its 60-minute access token. This compiles the real src/api.ts and
// drives it against a live server: a dead access token plus a live refresh token must heal itself,
// and a burned refresh token must not.
//
//   node tests/refresh.test.mjs
// SOUQ_SERVER_DIR points at the server project (default: a sibling folder named souq).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Inside the platform repo this app lives at mobile/rn, so the server is two folders up; the
// original standalone layout had the server as a sibling folder called souq.
const SERVER_DIR = process.env.SOUQ_SERVER_DIR
  || [path.resolve(APP_DIR, '..', '..'), path.resolve(APP_DIR, '..', 'souq')]
    .find((d) => fs.existsSync(path.join(d, 'server', 'index.js')))
  || path.resolve(APP_DIR, '..', 'souq');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

// 1) compile the module the app actually ships
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-api-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), '--outDir', out, '--module', 'esnext',
  '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'], { cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js'))) {
  console.log('FAIL api.ts did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}

// 2) a live server with a throwaway database
// A fixed range of random ports is how two runs collide (and how a run reaches a server that is
// still booting). Ask the OS for a port that is actually free.
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-data-'));
process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_DEMO_CODES: '1', SOUQ_DONATE_MIN_AGE_DAYS: '0', SOUQ_TEST_HARNESS: '1' },
  stdio: 'ignore',
});
const B = `http://127.0.0.1:${PORT}`;
// Readiness is a real condition, not a fixed delay: poll the health endpoint for up to 30s and
// stop with a clear message if the server never answers, instead of letting every later request
// die with ECONNREFUSED.
let up = false;
const deadline = Date.now() + 30000;
while (Date.now() < deadline && !up) {
  try { const r = await fetch(`${B}/api/meta`); up = r.ok; } catch { }
  if (!up) await sleep(200);
}
if (!up) {
  console.log(`FAIL the server never answered on ${B} within 30s (port ${PORT})`);
  try { server.kill('SIGKILL'); } catch { }
  process.exit(1);
}
ok('the server started', up);

try {
  const api = await import(path.join(out, 'api.js'));
  const phone = '0156' + String(Date.now()).slice(-7);
  const started = await (await fetch(`${B}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) })).json();
  const reg = await (await fetch(`${B}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'مستخدم', phone, pin: '482916', code: started.demo_code }),
  })).json();
  ok('sign-up returns an access token and a refresh token', !!reg.token && !!reg.refresh_token);

  let rotated = null;
  api.onTokens((t) => { rotated = t; });

  api.setAuthToken('dead-token', reg.refresh_token);
  const me = await api.fetchMe();
  ok('an expired access token is refreshed and the call retried', !!me && me.name === 'مستخدم', JSON.stringify(me));
  ok('the rotated pair is handed to the app to persist', !!rotated && rotated.token !== reg.token && rotated.refresh_token !== reg.refresh_token);
  ok('the new refresh token is the one in use', api.getRefreshToken() === rotated.refresh_token);
  ok('the next call needs no refresh', (await api.fetchMe()).name === 'مستخدم');

  api.setAuthToken('dead-token');
  api.setRefreshToken(null);
  let threw = null;
  try { await api.fetchMe(); } catch (e) { threw = e; }
  ok('without a refresh token the 401 is surfaced', !!threw && threw.status === 401, threw && threw.status);

  api.setAuthToken('dead-token', reg.refresh_token);
  let reused = null;
  try { await api.fetchMe(); } catch (e) { reused = e; }
  ok('a burned refresh token is refused', !!reused && reused.status === 401, reused && reused.status);
} finally {
  server.kill('SIGTERM');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
