// Test harness: boots a throwaway server (fresh DB, temp data dir) on a free port,
// runs the given test scripts against it one after another, then shuts it down and
// deletes the temp data. Nothing here touches the real data folder.
//
//   node test/with-server.cjs test/run.js                       one script
//   node test/with-server.cjs --suite required                  everything that blocks a merge
//   node test/with-server.cjs --suite all                       required + quarantined
//   node test/with-server.cjs --no-ratelimit test/run.js        rate limits off (test mode only)
//   node test/with-server.cjs --suite required --junit reports/junit.xml --summary reports/summary.json
//
// --no-ratelimit sets SOUQ_TEST_NO_RATELIMIT=1 on the server (all limits off). The suite
// adapts: tests that expect a 429 check for the allowed response instead. See APP-NOTES.
// Every server this harness boots also gets SOUQ_TEST_HARNESS=1: the no-ratelimit flag only
// works behind that marker, and a server seeing the flag without it refuses to start.
//
// Determinism: the database is seeded ONCE into a template, and every script gets its own copy
// of that template instead of running the seed again. Same data for every script, every run,
// and a seed that breaks fails the whole run at the top instead of 27 times in a row.
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);

const flagValue = (name) => {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};
const has = (name) => argv.includes(name);
const noRatelimit = has('--no-ratelimit');
const keepTmp = has('--keep-tmp');
const junitPath = typeof flagValue('--junit') === 'string' ? flagValue('--junit') : null;
const summaryPath = typeof flagValue('--summary') === 'string' ? flagValue('--summary') : null;
const suiteName = typeof flagValue('--suite') === 'string' ? flagValue('--suite') : null;

const VALUE_FLAGS = new Set(['--suite', '--junit', '--summary']);
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUE_FLAGS.has(a)) { i++; continue; }
  if (a.startsWith('--')) continue;
  positional.push(a);
}

// ---- the suite list -------------------------------------------------------
const suiteFile = path.join(__dirname, 'suite.json');
const suite = JSON.parse(fs.readFileSync(suiteFile, 'utf8'));
const entriesOf = (tier) => suite.scripts.filter((s) => s.tier === tier);

let plan = [];
if (positional.length) {
  plan = positional.map((p) => {
    const found = suite.scripts.find((s) => s.path === p);
    return { path: p, tier: found ? found.tier : 'required', quarantine: found && found.quarantine };
  });
} else {
  const name = suiteName || 'required';
  if (name === 'required') plan = entriesOf('required');
  else if (name === 'quarantine') plan = entriesOf('quarantine');
  else if (name === 'all') plan = [...entriesOf('required'), ...entriesOf('quarantine')];
  else {
    console.error(`unknown suite "${name}" (use required, quarantine or all)`);
    process.exit(2);
  }
}
if (!plan.length) {
  console.error('nothing to run');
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

// A throwaway SMS provider for the scripts that need one (tests/mobile-api.test.mjs,
// tests/mobile-otp.test.mjs). It records
// what the server sent so a test can read the real code out of the message, exactly like a phone
// would. Scripts that do not ask for it keep running with no provider at all.
const startSmsMock = () => new Promise((resolve, reject) => {
  const inbox = [];
  const srv = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/sms')) {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        try { const m = JSON.parse(body || '{}'); inbox.push({ to: String(m.to || ''), text: String(m.text || '') }); } catch { }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/sms/last')) {
      const to = new URL(req.url, 'http://x').searchParams.get('to') || '';
      const hit = [...inbox].reverse().find((m) => !to || m.to === to) || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(hit || {}));
      return;
    }
    res.writeHead(404); res.end();
  });
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});

const SCRIPT_TIMEOUT_MS = Number(process.env.SOUQ_SCRIPT_TIMEOUT_MS || 240000);

// Run one script against its server. Its output goes to a file as well as the terminal, so a
// failure can be quoted in the summary instead of being scrolled away, and so the assertions
// can be read back out of it for the report.
const runScript = (script, server, base, env, dir, smsMock) =>
  new Promise((resolve) => {
    const logPath = path.join(dir, 'output.log');
    const out = fs.createWriteStream(logPath);
    const c = spawn(process.execPath, ['--no-warnings', script], { cwd: ROOT, env: { ...env, BASE: base } });
    c.stdout.pipe(out); c.stderr.pipe(out);
    c.stdout.pipe(process.stdout); c.stderr.pipe(process.stderr);
    const timer = setTimeout(() => { timedOut.push(script); c.kill('SIGKILL'); }, SCRIPT_TIMEOUT_MS);
    c.on('exit', (code, signal) => {
      clearTimeout(timer);
      // SIGTERM asks the server to close its listener and its database and exit cleanly, which is
      // also what lets a coverage run write its files. SIGKILL is only the last resort.
      server.kill('SIGTERM');
      const hardKill = setTimeout(() => server.kill('SIGKILL'), 8000);
      server.on('exit', () => clearTimeout(hardKill));
      if (smsMock) smsMock.srv.close();
      resolve({ status: code ?? (signal ? 1 : 0), signal, log: logPath });
    });
  });

const lastLines = (file) => {
  try {
    const text = fs.readFileSync(file, 'utf8').split('\n').filter((l) => /FAIL|Error|not ok|Timed out|assert/i.test(l));
    return text.slice(-3).map((l) => l.trim().slice(0, 160)).join(' | ');
  } catch { return ''; }
};

// ---- assertions, read back out of a script's own output -------------------
// The scripts grew up in three shapes (PASS/FAIL lines, tick/cross lines, and node:test's TAP),
// so the report understands all three instead of asking anyone to rewrite their assertions.
const parseAssertions = (text) => {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#\s.*$/, '');
    let m;
    if ((m = /^\s*(PASS|FAIL)\s+(.+?)\s*$/.exec(line))) { out.push({ name: m[2], ok: m[1] === 'PASS' }); continue; }
    if ((m = /^\s*(✓|✗)\s+(.*?)\s*$/.exec(line))) { out.push({ name: m[2] || '(unnamed assertion)', ok: m[1] === '✓' }); continue; }
    if ((m = /^\s*(not ok|ok)\s+\d+\s+-\s+(.*?)\s*$/.exec(line))) { out.push({ name: m[2] || '(unnamed test)', ok: m[1] === 'ok' }); continue; }
  }
  return out;
};

const escapeXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

// ---- residue check --------------------------------------------------------
// A test that writes into the repository leaves a mess the next person has to explain. Snapshot
// the tree before and after and name anything that appeared.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'reports', 'coverage', '.cache', 'tmp', '.vite']);
const snapshot = (dir, base = dir, acc = new Set()) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      snapshot(full, base, acc);
    } else if (!/\.(db|db-wal|db-shm|sqlite|log)$/.test(e.name)) {
      acc.add(path.relative(base, full));
    }
  }
  return acc;
};

const buildTemplate = (tmp) => {
  const dir = path.join(tmp, 'template');
  const dataDir = path.join(dir, 'data');
  const dbPath = path.join(dir, 'souq.db');
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    SOUQ_DB: dbPath,
    SOUQ_DATA_DIR: dataDir,
    SOUQ_TEST_HARNESS: '1',
    SOUQ_DEMO_CODES: '1',
    SOUQ_DONATE_MIN_AGE_DAYS: '0',
  };
  const r = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: ROOT, env, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`template seed failed (exit ${r.status}): ${(r.stderr || r.stdout || '').slice(-400)}`);
  }
  // The seed process has closed the database, so the write-ahead log is checkpointed into the one
  // file. Assert it: copying a database with a live -wal next to it produces a truncated copy, and
  // that failure looks like a random test failure much later.
  for (const sidecar of [dbPath + '-wal', dbPath + '-shm']) {
    if (fs.existsSync(sidecar)) {
      throw new Error(`template is not checkpointed: ${path.basename(sidecar)} still exists`);
    }
  }
  return { dbPath, dataDir };
};

const copyTemplate = (template, dir) => {
  const dbPath = path.join(dir, 'souq.db');
  const dataDir = path.join(dir, 'data');
  fs.copyFileSync(template.dbPath, dbPath);
  if (fs.existsSync(template.dataDir)) fs.cpSync(template.dataDir, dataDir, { recursive: true });
  else fs.mkdirSync(dataDir, { recursive: true });
  return { dbPath, dataDir };
};

(async () => {
  const timedOut = [];
  const retried = [];
  const results = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-test-'));
  const failures = [];
  const before = snapshot(ROOT);
  const startedAt = Date.now();

  let template;
  try {
    template = buildTemplate(tmp);
  } catch (e) {
    console.error(`\nharness: ${e.message}`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { }
    process.exit(1);
  }

  const runOne = async (entry) => {
    const script = entry.path;
    if (!fs.existsSync(path.join(ROOT, script))) {
      failures.push(`${script} (missing file)`);
      results.push({ script, ok: false, status: 'missing', assertions: [], seconds: 0, log: null });
      return;
    }
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dir = fs.mkdtempSync(path.join(tmp, 's-'));
    const db = copyTemplate(template, dir);
    // Guard: a test run must never point at a real database. If the path is not inside this run's
    // temp folder, stop instead of risking someone's data folder.
    for (const p of [db.dbPath, db.dataDir]) {
      if (!path.resolve(p).startsWith(path.resolve(tmp) + path.sep)) {
        console.error(`harness: refusing to run with a path outside the temp dir: ${p}`);
        process.exit(1);
      }
    }
    // sign-up flood test needs the real limit; everything else registers many throwaway accounts
    const realLimit = /redteam-souq2/.test(script);
    const env = {
      ...process.env, PORT: String(port),
      SOUQ_DB: db.dbPath, SOUQ_DATA_DIR: db.dataDir,
      SOUQ_SIGNUP_LIMIT: realLimit ? '8' : (process.env.SOUQ_SIGNUP_LIMIT || '10000'),
      SOUQ_TERM_LIMIT: process.env.SOUQ_TERM_LIMIT || '10000',
      // the global /api ceiling stays on but is lifted for the suite, like the other limits above
      SOUQ_API_LIMIT: process.env.SOUQ_API_LIMIT || '100000',
      SOUQ_TEST_HARNESS: '1',
      // the WhatsApp webhook refuses an unsigned POST, so the suite carries a known secret
      SOUQ_WA_VERIFY_TOKEN: process.env.SOUQ_WA_VERIFY_TOKEN || 'test-verify-token',
      SOUQ_WA_APP_SECRET: process.env.SOUQ_WA_APP_SECRET || 'test-app-secret',
      SOUQ_OTP_UNCONFIRMED_FALLBACK_MS: process.env.SOUQ_OTP_UNCONFIRMED_FALLBACK_MS || '60000',
      // a suite cannot wait 30 seconds for the next TOTP step; production keeps the default of 1
      SOUQ_TOTP_WINDOW: process.env.SOUQ_TOTP_WINDOW || '5',
      SOUQ_DONATE_MIN_AGE_DAYS: process.env.SOUQ_DONATE_MIN_AGE_DAYS || '0',
      // the general suites pile up symbolic listings (the ban ladder needs them); the cap itself is
      // proven in tests/symbolic-abuse.test.mjs, which reads the real number from /api/meta
      SOUQ_DONATE_ACTIVE_CAP: process.env.SOUQ_DONATE_ACTIVE_CAP || (/symbolic-abuse/.test(script) ? '3' : '20'),
    };
    if (noRatelimit) env.SOUQ_TEST_NO_RATELIMIT = '1'; else delete env.SOUQ_TEST_NO_RATELIMIT;
    let smsMock = null;
    if (/(mobile-api|mobile-otp)/.test(script)) {
      smsMock = await startSmsMock();
      env.SOUQ_SMS_PROVIDER_URL = `http://127.0.0.1:${smsMock.port}/sms`;
      env.SOUQ_SMS_PROVIDER_KEY = 'test-key';
      env.SOUQ_TEST_SMS_MOCK = `http://127.0.0.1:${smsMock.port}`;
      env.SOUQ_DEMO_CODES = '0'; // the mock is the provider here: nothing may claim a demo code
    } else {
      // the suites that read a code from the response opt in explicitly; the default is off
      env.SOUQ_DEMO_CODES = '1';
    }
    const tag = entry.tier === 'quarantine' ? ' [quarantined]' : '';
    console.log(`\n========== ${script}${tag}  (fresh db, port ${port}, rate limits: ${noRatelimit ? 'OFF' : 'on'}) ==========`);
    const scriptStart = Date.now();
    const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
    let result;
    if (!(await waitForServer(base, 30000))) {
      // a port can be taken between freePort() closing and the server binding; that is a harness
      // problem, not a product failure, so it gets one retry on a fresh port before it is reported
      server.kill();
      const retryPort = await freePort();
      const retryBase = `http://127.0.0.1:${retryPort}`;
      Object.assign(env, { PORT: String(retryPort) });
      const retry = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
      if (!(await waitForServer(retryBase, 30000))) {
        failures.push(`${script} (server did not start)`);
        results.push({ script, ok: false, status: 'no-server', assertions: [], seconds: 0, log: null });
        retry.kill();
        return;
      }
      console.log(`   (port ${port} was not usable, retried on ${retryPort})`);
      retried.push(script);
      result = await runScript(script, retry, retryBase, env, dir, smsMock);
    } else {
      result = await runScript(script, server, base, env, dir, smsMock);
    }
    const seconds = Math.round((Date.now() - scriptStart) / 100) / 10;
    const output = (() => { try { return fs.readFileSync(result.log, 'utf8'); } catch { return ''; } })();
    const assertions = parseAssertions(output);
    const ok = result.status === 0;
    if (!ok) failures.push(`${script} (exit ${result.status ?? result.signal})${result.log ? ' - ' + lastLines(result.log) : ''}`);
    results.push({ script, ok, tier: entry.tier, status: result.status, assertions, seconds, log: result.log });
  };

  for (const entry of plan) await runOne(entry);

  const after = snapshot(ROOT);
  const added = [...after].filter((f) => !before.has(f));
  if (!keepTmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { } }

  const totalSeconds = Math.round((Date.now() - startedAt) / 100) / 10;
  const requiredFailures = results.filter((r) => !r.ok && r.tier !== 'quarantine');
  const quarantinedFailures = results.filter((r) => !r.ok && r.tier === 'quarantine');
  const assertionCount = results.reduce((n, r) => n + r.assertions.length, 0);
  const assertionFails = results.reduce((n, r) => n + r.assertions.filter((a) => !a.ok).length, 0);

  const summary = [
    `scripts: ${plan.length}`,
    `timed out: ${timedOut.length ? timedOut.join(', ') : 'none'}`,
    `harness retries (port taken): ${retried.length ? retried.join(', ') : 'none'}`,
    `assertions seen: ${assertionCount} (${assertionFails} failing)`,
    `failures: ${requiredFailures.length ? requiredFailures.map((r) => r.script).join(', ') : 'none'}`,
    `quarantined failures (do not block): ${quarantinedFailures.length ? quarantinedFailures.map((r) => r.script).join(', ') : 'none'}`,
    `leftover files in the repo: ${added.length ? added.join(', ') : 'none'}`,
    `total: ${totalSeconds}s`,
  ];

  if (junitPath) {
    const suites = results.map((r) => {
      const cases = r.assertions.length
        ? r.assertions
        : [{ name: `${r.script} (script exit ${r.status})`, ok: r.ok }];
      const body = cases.map((a) => {
        const name = escapeXml(a.name);
        if (a.ok) return `    <testcase classname="${escapeXml(r.script)}" name="${name}" time="0"/>`;
        return `    <testcase classname="${escapeXml(r.script)}" name="${name}" time="0"><failure message="${name}"/></testcase>`;
      }).join('\n');
      const fails = cases.filter((a) => !a.ok).length;
      return `  <testsuite name="${escapeXml(r.script)}" tests="${cases.length}" failures="${fails}" time="${r.seconds}"${r.tier === 'quarantine' ? ' skipped="0"' : ''}>\n${body}\n  </testsuite>`;
    }).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="souq-integration" tests="${results.reduce((n, r) => n + Math.max(1, r.assertions.length), 0)}" failures="${results.reduce((n, r) => n + r.assertions.filter((a) => !a.ok).length + (r.ok ? 0 : (r.assertions.length ? 0 : 1)), 0)}" time="${totalSeconds}">\n${suites}\n</testsuites>\n`;
    fs.mkdirSync(path.dirname(path.resolve(ROOT, junitPath)), { recursive: true });
    fs.writeFileSync(path.resolve(ROOT, junitPath), xml);
    console.log(`junit: ${junitPath}`);
  }
  if (summaryPath) {
    fs.mkdirSync(path.dirname(path.resolve(ROOT, summaryPath)), { recursive: true });
    fs.writeFileSync(path.resolve(ROOT, summaryPath), JSON.stringify({
      suite: suiteName || (positional.length ? 'custom' : 'required'),
      started_at: new Date(startedAt).toISOString(),
      total_seconds: totalSeconds,
      assertions: assertionCount,
      assertion_failures: assertionFails,
      leftover_files: added,
      scripts: results.map((r) => ({
        script: r.script, tier: r.tier, ok: r.ok, status: r.status, seconds: r.seconds,
        assertions: r.assertions.length,
        failed_assertions: r.assertions.filter((a) => !a.ok).map((a) => a.name),
      })),
    }, null, 2));
    console.log(`summary: ${summaryPath}`);
  }

  if (requiredFailures.length) {
    console.error('\n' + summary.join('\n'));
    console.error('\nFAILED');
    process.exit(1);
  }
  console.log('\n' + summary.join('\n'));
  if (added.length) {
    console.error('\nharness: the run left files behind in the repository (listed above). A test that writes into the tree is a bug in the test.');
    process.exit(1);
  }
  if (quarantinedFailures.length) {
    // the gate stays green, but the run does not get to call itself green
    console.log(`\nPASSED WITH ${quarantinedFailures.length} QUARANTINED FAILURE(S) (${plan.length} scripts)`);
    process.exit(0);
  }
  console.log(`\nALL SCRIPTS PASSED (${plan.length})`);
  process.exit(0);
})();
