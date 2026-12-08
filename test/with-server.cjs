// Test harness: boots a throwaway server (fresh DB, temp data dir) on a free port,
// runs the given test scripts against it one after another, then shuts it down and
// deletes the temp data. Nothing here touches the real data folder.
//
//   node test/with-server.cjs test/run.js
//   node test/with-server.cjs test/run.js tests/recovery.test.mjs tests/redteam-souq.mjs
//   node test/with-server.cjs --no-ratelimit test/run.js     (rate limits off, test mode only)
//
// --no-ratelimit sets SOUQ_TEST_NO_RATELIMIT=1 on the server (all limits off). The suite
// adapts: tests that expect a 429 check for the allowed response instead. See APP-NOTES.
// Every server this harness boots also gets SOUQ_TEST_HARNESS=1: the no-ratelimit flag only
// works behind that marker, and a server seeing the flag without it refuses to start.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const noRatelimit = argv.includes('--no-ratelimit');
const scripts = argv.filter((a) => !a.startsWith('--'));
if (!scripts.length) {
  console.error('usage: node test/with-server.cjs [--no-ratelimit] <script.js> [more scripts...]');
  process.exit(2);
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const waitForServer = async (base, ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(base + '/api/meta');
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-test-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const failures = [];
  const runOne = async (script) => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dir = fs.mkdtempSync(path.join(tmp, 's-'));
    // sign-up flood test needs the real limit; everything else registers many throwaway accounts
    const realLimit = /redteam-souq2/.test(script);
    const env = {
      ...process.env, PORT: String(port),
      SOUQ_DB: path.join(dir, 'souq.db'), SOUQ_DATA_DIR: path.join(dir, 'data'),
      SOUQ_SIGNUP_LIMIT: realLimit ? '8' : (process.env.SOUQ_SIGNUP_LIMIT || '10000'),
      SOUQ_TERM_LIMIT: process.env.SOUQ_TERM_LIMIT || '10000',
      SOUQ_TEST_HARNESS: '1',
    };
    if (noRatelimit) env.SOUQ_TEST_NO_RATELIMIT = '1'; else delete env.SOUQ_TEST_NO_RATELIMIT;
    console.log(`\n========== ${script}  (fresh db, port ${port}, rate limits: ${noRatelimit ? 'OFF' : 'on'}) ==========`);
    const seed = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });
    if (seed.status !== 0) { failures.push(script + ' (seed failed)'); return; }
    const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
    if (!(await waitForServer(base, 30000))) { failures.push(script + ' (server did not start)'); server.kill(); return; }
    const r = spawnSync(process.execPath, ['--no-warnings', script], { cwd: ROOT, env: { ...env, BASE: base }, stdio: 'inherit' });
    if (r.status !== 0) failures.push(`${script} (exit ${r.status})`);
    server.kill('SIGTERM');
  };
  for (const script of scripts) await runOne(script);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }

  if (failures.length) {
    console.error('\nFAILED: ' + failures.join(', '));
    process.exit(1);
  }
  console.log(`\nALL SCRIPTS PASSED (${scripts.length})`);
  process.exit(0);
})();
