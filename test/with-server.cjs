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
const crypto = require('node:crypto');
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
// how many entries in this run reported through test/helpers/assert.cjs (see the 'protocol:' line)
let protocolRun = 0;
// how many entries in this run are node:test files judged by their tap block
let tapRun = 0;
if (positional.length) {
  plan = positional.map((p) => {
    const found = suite.scripts.find((s) => s.path === p);
    // Spread the suite entry instead of re-listing its fields: the hand-built copy silently dropped
    // every field added later, which is how the per-entry floors (`assertions`/`cases`) reached the
    // harness for a --suite run and not for a positional one - the floor check then had nothing to
    // compare against and reported "entries below their floor: none" while a breach was present.
    return { ...(found || {}), path: p, tier: found ? found.tier : 'required' };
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

// Readiness fails closed, and ownership is proven rather than inferred.
//
// It used to return true on any status below 500, so a foreign server counted as "up" - and this was
// live, not theoretical: freePort() closes its listener and hands back the number while the previous
// script's server still has up to eight seconds of SIGKILL grace, so the next script could be handed
// that port, get a 200 from the dying server on its first probe, and run against the previous script's
// server and database. Now the answer must be ok AND carry the SOUQ_BOOT_ID this harness sent for this
// attempt. Three outcomes are named separately, because they mean different things to whoever reads it.
const waitForServer = async (base, ms, bootId, stderrTail) => {
  const until = Date.now() + ms;
  let probes = 0, last = '';
  while (Date.now() < until) {
    probes++;
    try {
      const r = await fetch(base + '/api/meta');
      if (r.ok) {
        const body = await r.json().catch(() => ({}));
        if (body.boot_id === bootId) return { ok: true, probes };
        last = body.boot_id === undefined
          ? 'no boot_id at all: it is not a harness-started build, refusing to assert against a server this test did not start'
          : `answered with boot_id ${String(body.boot_id)} but this harness started ${bootId}: another process owns that port`;
        // a server that answers and is not ours will keep answering: stop probing at the first refusal
        break;
      }
      last = `status ${r.status}`;
    } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 200));
  }
  const tail = (stderrTail && stderrTail()) || '';
  return { ok: false, probes, reason: `${last || 'no answer'}${tail ? ' | child stderr: ' + tail.slice(-600) : ''}` };
};

// SIGTERM first (a server closes its listener and database cleanly), SIGKILL if it is still there after
// the grace period. A failed attempt must not leave a child alive holding the port for the retry.
const killServer = async (child, graceMs = 8000) => {
  if (!child || child.exitCode !== null) return;
  try { child.kill('SIGTERM'); } catch { }
  const until = Date.now() + graceMs;
  while (Date.now() < until && child.exitCode === null) await new Promise((r) => setTimeout(r, 100));
  if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { } }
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
const runScript = (script, server, base, env, dir, smsMock, extraArgs = []) =>
  new Promise((resolve) => {
    const logPath = path.join(dir, 'output.log');
    const out = fs.createWriteStream(logPath);
    // --test-reporter=tap is passed explicitly for node:test entries. The default reporter is picked by
    // whether stdout is a TTY; under the harness it is always a pipe, so the shape the gate reads would
    // be decided by an environment detail instead of by the entry.
    const argv = ['--no-warnings', ...extraArgs, script];
    const childEnv = { ...env, BASE: base };
    const c = spawn(process.execPath, argv, { cwd: ROOT, env: childEnv });
    c.stdout.pipe(out); c.stderr.pipe(out);
    c.stdout.pipe(process.stdout); c.stderr.pipe(process.stderr);
    // A script that dies before it prints anything is not a failed assertion, it is a failure to start,
    // and the difference is invisible in a bare exit code. Keep both streams' sizes and the head of
    // stderr so a failure can be described instead of guessed at.
    let outBytes = 0, errBytes = 0, errText = '';
    c.stdout.on('data', (d) => { outBytes += d.length; });
    c.stderr.on('data', (d) => { errBytes += d.length; if (errText.length < 8000) errText += d.toString(); });
    const diag = () => ({ argv, cwd: ROOT, code: c.exitCode, signal: c.signalCode, outBytes, errBytes, errText });
    const timer = setTimeout(() => { timedOut.push(script); c.kill('SIGKILL'); }, SCRIPT_TIMEOUT_MS);
    // 'close', not 'exit': 'exit' fires when the process is gone, which can be before its last writes
    // have been read off the pipe - a verbose script then loses exactly the tail that explains a
    // failure. And the log stream is closed before the caller reads the file, so the last line is on
    // disk when it is parsed.
    c.on('close', (code, signal) => {
      clearTimeout(timer);
      // SIGTERM asks the server to close its listener and its database and exit cleanly, which is
      // also what lets a coverage run write its files. SIGKILL is only the last resort.
      server.kill('SIGTERM');
      const hardKill = setTimeout(() => server.kill('SIGKILL'), 8000);
      server.on('exit', () => clearTimeout(hardKill));
      if (smsMock) smsMock.srv.close();
      out.end(() => resolve({ status: code ?? (signal ? 1 : 0), signal, log: logPath, diag: diag() }));
    });
  });

// The reason quoted for a failure comes from judge(): the failure lines it actually counted and the
// summary it read. A grep over the whole log for FAIL|Error|not ok happily quotes "failures: 0" or a
// server-side "Error:" from a line that explains nothing about the verdict.
const reasonFrom = (verdict, text) => {
  const names = (verdict.printedFails || []).slice(0, 3).map((a) => String(a.name).trim().slice(0, 140));
  if (names.length) return 'counted failures: ' + names.join(' | ');
  if (verdict.summary && verdict.summary.shape) return `summary says ${verdict.summary.shape}`;
  const lines = String(text).split('\n').filter((l) => l.trim());
  return lines.slice(-3).map((l) => l.trim().slice(0, 140)).join(' | ');
};

// ---- assertions, read back out of a script's own output -------------------
// The parsers and the pass/fail verdict live in test/gate-rules.cjs so that tests/gate-formats.test.mjs
// can drive them directly: the failure check is a rule that must not narrow silently, and a rule
// inside this file could only be tested by running whole scripts through it.
const { parseAssertions, parseSummaryAssertions, judge, judgeTap } = require('./gate-rules.cjs');

const escapeXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

// ---- residue check --------------------------------------------------------
// A test that writes into the repository leaves a mess the next person has to explain. Snapshot
// the tree before and after and name anything that appeared.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'reports', 'coverage', '.cache', 'tmp', '.vite']);
// An entry flagged "needs_dist": 1 is checked against a served SPA page, and a clean checkout has no
// web/dist. The test CANNOT write the fixture itself: server/index.js decides `if (fs.existsSync(distDir))`
// once, when the module loads, and this harness starts the server before the script runs. A file written
// later would be ignored and the SPA route would not exist at all. So the fixture is created here, before
// boot, and removed in a finally after the script - the leftover check below is what proves it went.
const DIST_INDEX = 'web/dist/index.html';
const makeDistFixture = () => {
  const full = path.join(ROOT, DIST_INDEX);
  if (fs.existsSync(full)) return false;
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>souq header check</title></head><body><div id="root"></div></body></html>\n');
  return true;
};
const removeDistFixture = () => {
  try { fs.rmSync(path.join(ROOT, DIST_INDEX), { force: true }); } catch { }
  try { const d = path.join(ROOT, 'web/dist'); if (fs.existsSync(d) && fs.readdirSync(d).length === 0) fs.rmdirSync(d); } catch { }
};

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
    // The argv additions an entry needs on top of --no-warnings. Only the tap reporter so far.
    const extraArgs = entry.protocol === 'tap' ? ['--test-reporter=tap'] : [];
    if (!fs.existsSync(path.join(ROOT, script))) {
      failures.push(`${script} (missing file)`);
      results.push({ script, ok: false, status: 'missing', reason: 'missing file', assertions: [], seconds: 0, log: null });
      console.log(`\n--- ${script}: no such file under ${ROOT}. This is a path mistake, not a failing test.`);
      return;
    }
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    // must happen before any boot(): see makeDistFixture
    const madeDist = entry.needs_dist ? makeDistFixture() : false;
    if (madeDist) console.log(`   (created ${DIST_INDEX} for this entry: the checkout had no build)`);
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
    // the freshness marker for a converted script's ##GATE## line: fresh per script, never a literal
    const gateNonce = crypto.randomUUID();
    const env = {
      ...process.env, PORT: String(port), SOUQ_GATE_NONCE: gateNonce,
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
    // a fresh boot id per attempt: a stale server from an earlier script, and a retry that did not
    // actually land, both fail the check instead of quietly answering
    const boot = async (bootPort) => {
      const bootId = crypto.randomUUID();
      const child = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: ROOT, env: { ...env, PORT: String(bootPort), SOUQ_BOOT_ID: bootId }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d.toString(); });
      child.stdout.on('data', () => { });
      const ready = await waitForServer(`http://127.0.0.1:${bootPort}`, 30000, bootId, () => stderr);
      return { child, ready, bootId };
    };
    let result;
    const first = await boot(port);
    if (!first.ready.ok) {
      // a port can be taken between freePort() closing and the server binding; that is a harness
      // problem, not a product failure, so it gets one retry on a fresh port before it is reported
      console.log(`   (port ${port} was refused: ${first.ready.reason})`);
      await killServer(first.child);
      const retryPort = await freePort();
      const retryBase = `http://127.0.0.1:${retryPort}`;
      const second = await boot(retryPort);
      if (!second.ready.ok) {
        failures.push(`${script} (server did not start: ${second.ready.reason})`);
        results.push({ script, ok: false, status: 'no-server', reason: `server did not start: ${second.ready.reason}`, assertions: [], seconds: 0, log: null });
        await killServer(second.child);
        // the failure path must clean up the fixture too: a run that never reached the script must not
        // leave a fake build behind that makes the next run pass for the wrong reason
        if (madeDist) removeDistFixture();
        return;
      }
      console.log(`   (retried on ${retryPort}, probes: ${second.ready.probes})`);
      retried.push(script);
      result = await runScript(script, second.child, retryBase, { ...env, PORT: String(retryPort) }, dir, smsMock, extraArgs);
    } else {
      result = await runScript(script, first.child, base, env, dir, smsMock, extraArgs);
    }
    const seconds = Math.round((Date.now() - scriptStart) / 100) / 10;
    const output = (() => { try { return fs.readFileSync(result.log, 'utf8'); } catch { return ''; } })();
    // Exit 0 is not the same as "nothing failed". The suite's dominant shape is
    // `c ? pass++ : console.log('FAIL', ...)`, which prints a failure and then exits 0, and the
    // harness used to read that as a pass - so a script could print FAIL on every line and still be
    // counted green. A printed failure is a failure: any FAIL/not-ok/cross line, or a summary line
    // that states failures, fails the script even when the process exited 0. The verdict itself is
    // in gate-rules.cjs (judge) so every marker QA tried has a test.
    const protocolEntry = entry.protocol === 1;
    const tapEntry = entry.protocol === 'tap';
    if (protocolEntry) protocolRun += 1;
    if (tapEntry) tapRun += 1;
    // A node:test file speaks in TAP, not in the suite's summary shape, so it is judged by judgeTap and
    // its numbers are taken from the "# tests" line. The verdict is reshaped into the same object the
    // rest of this file reads, so a tap entry gets the same treatment everywhere downstream: its count
    // is `# tests`, it never counts as "printed no summary", and its problems are the failure reason.
    const verdict = tapEntry
      ? (() => {
          const v = judgeTap({ status: result.status, text: output, allowSkipped: entry.allow_skipped || 0 });
          const b = v.block || {};
          // A tap file's failures are named, not just counted. Before this, a red tap entry reported
          // `assertions: 0, failed_assertions: []` and the reason lived only in the log: the suite knew
          // something failed and could not say what, which is the same defect as a check that cannot fail,
          // one layer up. Each column-0 `not ok N - name` becomes a named failed assertion; a `# TODO`
          // line is not a failure (the reporter counts it in # todo), so it is left out here as well.
          const notOk = String(output).split('\n')
            .filter((l) => /^not ok \d+ - /.test(l) && !/# TODO/.test(l))
            .map((l) => ({ ok: false, name: l.replace(/^not ok \d+ - /, '').replace(/\s+#\s.*$/, '').trim() || '(unnamed tap case)' }));
          return {
            assertions: notOk,
            printedFails: v.problems.map((p) => ({ ok: false, name: p })),
            summary: { failed: (b.fail || 0) + (b.cancelled || 0) + (b.skipped || 0) + (b.todo || 0), shape: 'tap', tests: b.tests || 0 },
            saysNothing: false,
            ok: v.ok,
            gateProblem: v.ok ? null : v.problems.join(' | '),
            tap: v,
          };
        })()
      : judge({ status: result.status, text: output, gate: protocolEntry ? { script, nonce: gateNonce, asserts_nothing: entry.asserts_nothing || null } : null });
    if (verdict.gateProblem) {
      failures.push(`${script} (gate protocol: ${verdict.gateProblem})`);
      console.log(`\n--- ${script}: gate protocol ---`);
      console.log('  ' + verdict.gateProblem);
    }
    const assertions = verdict.assertions;
    const printedFails = verdict.printedFails;
    const summaryNow = verdict.summary;
    // A script that cannot say how many assertions it ran is not green, it is unknown. Every script
    // in the suite has to end with a summary line - either the canonical `SUMMARY passed=N failed=M`
    // or one of the shapes already in use ("N passed, M failed", "# pass N / # fail M", "N pass M
    // fail", "N of M", "N holes of M"). Without one the printed number is a guess.
    // A script is countable if it says its numbers in EITHER of the two shapes the suite already uses:
    // a summary line, or one PASS/FAIL line per assertion (that IS the unified output - the harness
    // parses it). A script that prints neither is unknown, and unknown is not green.
    // Zero assertions is not a pass. A script that measures something on the server and runs no
    // assertions is not a test, so it has to SAY why: SUMMARY passed=0 failed=0 reason="..."
    const saysNothing = verdict.saysNothing;
    const ok = verdict.ok;
    if (result.status === 0 && saysNothing) {
      failures.push(`${script} (printed no summary line: it never says how many assertions it ran)`);
      console.log(`\n--- ${script} printed no summary line ---`);
      console.log('  add a last line: SUMMARY passed=<n> failed=<m>');
    }
    if (result.status === 0 && !ok) {
      failures.push(`${script} (exit 0 but printed ${printedFails.length || summaryNow.failed} failure(s): ${(printedFails[0] && printedFails[0].name) || summaryNow.shape})`);
      console.log(`\n--- ${script} exited 0 but printed ${printedFails.length || summaryNow.failed} failure(s) ---`);
      for (const a of printedFails.slice(0, 5)) console.log('  FAIL ' + a.name);
    }
    if (!ok) {
      failures.push(`${script} (exit ${result.status ?? result.signal})${result.log ? ' - ' + reasonFrom(verdict, output) : ''}`);
      const d = result.diag || {};
      const envKeys = ['SOUQ_DB', 'SOUQ_DATA_DIR', 'BASE'].map((k) => `${k}=${env[k] ?? base ?? ''}`).join(' ');
      console.log(`\n--- ${script} did not report a usable result (a start failure, or a run that printed no numbers) ---`);
      console.log(`  argv: ${[process.execPath, ...(d.argv || [])].join(' ')}`);
      console.log(`  cwd: ${d.cwd}`);
      console.log(`  env: ${envKeys}`);
      console.log(`  exit code: ${d.code}   signal: ${d.signal}`);
      console.log(`  stdout bytes: ${d.outBytes}   stderr bytes: ${d.errBytes}`);
      const head = String(d.errText || '').split('\n').filter(Boolean).slice(0, 20);
      if (head.length) console.log('  stderr (first 20 lines):\n    ' + head.join('\n    '));
      else console.log('  stderr: empty');
      console.log('  re-run it by hand with exactly that argv, cwd and env.\n');
    }
    // Where the number comes from, in the order the protocol says: a tap block for a node:test file, the
    // ##GATE## line for a converted script (it prints no assertion lines and often no summary at all, so
    // `stated` was 0 for every converted entry and the per-entry floor had nothing to measure), then a
    // summary line, then nothing.
    const gateLine = !tapEntry && verdict.gates && verdict.gates.length === 1 && !verdict.gates[0].malformed ? verdict.gates[0] : null;
    const stated = tapEntry ? { count: summaryNow.tests || 0, shape: 'tap' }
      : gateLine ? { count: gateLine.asserted || 0, shape: '##GATE##' }
        : assertions.length ? { count: 0, shape: null } : parseSummaryAssertions(output);
    results.push({ script, ok, tier: entry.tier, protocol: entry.protocol ?? null, status: result.status, assertions, stated, seconds, log: result.log });
    // A floor per entry, because the ratchet counts FILES and a file can shrink without moving it: a
    // converted script can drop from 40 checks to 3 and still count as converted, and a tap file can
    // drop from 40 asserts to 1 without `# tests` moving. `assertions` on a helper-protocol entry is
    // the count the module states about itself, `cases` on a tap entry is its `# tests` block. Both
    // are compared >=, and they are raised only in a visible diff (generated by test/floors.mjs).
    {
      // A floor is not only for marked entries: guards.mjs reports a count in one summary line and is a
      // required entry, so it carries `assertions` without a protocol marker. What must never happen is a
      // MARKED entry with no floor, and that is still checked below.
      const floorKey = tapEntry ? 'cases' : (protocolEntry || typeof entry.assertions === 'number' ? 'assertions' : null);
      const floor = floorKey ? entry[floorKey] : null;
      const measured = tapEntry ? (summaryNow.tests || 0) : (stated.count || 0);
      // A floor of 0 is not a floor: `typeof 0 === 'number'`, `1 < 0` is false, so neither the missing-floor
      // branch nor the below-floor branch fires and the entry reads as carrying its floor while measuring
      // nothing. Same for a negative, a fraction, and NaN. The rule is one integer, at least 1.
      const floorUsable = typeof floor === 'number' && Number.isInteger(floor) && floor >= 1;
      if (floorKey && !floorUsable) {
        // Fail closed. A marked entry with no floor simply stopped being measured, and nothing said so:
        // deleting one key from suite.json turned the entry's protection off with a green run.
        failures.push(`${script} (this entry has no usable ${floorKey} floor: ${JSON.stringify(floor)} - a floor must be an integer of at least 1, so run node test/floors.mjs)`);
        results[results.length - 1].ok = false;
        results[results.length - 1].floorShort = `no ${floorKey} floor`;
        console.log(`\n--- ${script} has no ${floorKey} floor ---`);
        console.log(`  a protocol entry without a usable floor is not measured. ${JSON.stringify(floor)} is not a floor: it must be an integer of at least 1. Run node test/floors.mjs against a green run to set it.`);
      } else if (floorUsable && measured < floor) {
        failures.push(`${script} (fell below its ${floorKey} floor: ${measured} < ${floor})`);
        // the verdict comes from results[].ok (requiredFailures), not from this array: a floor breach
        // that only pushed a line here was green, which is the defect this whole file exists to stop
        results[results.length - 1].ok = false;
        results[results.length - 1].floorShort = `${floorKey} ${measured} < ${floor}`;
        console.log(`\n--- ${script} fell below its floor ---`);
        console.log(`  ${floorKey}: ${measured} measured, ${floor} is the floor in test/suite.json. A change that removes checks has to raise its hand: lower the floor in a visible diff, or restore the checks.`);
      }
    }
    if (madeDist) {
      removeDistFixture();
      // The tree snapshot SKIPS every directory named dist (it is a build output), so it cannot see this
      // file: the leftover proof for the fixture has to be its own check, not the snapshot.
      if (fs.existsSync(path.join(ROOT, DIST_INDEX))) failures.push(`${script} (the web/dist fixture it created was not removed)`);
    }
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
  // A printed assertion count is not a coverage count. Some scripts print nothing and speak only through
  // their exit code (a node:assert script that throws, a red-team harness that fails by exiting non-zero).
  // Saying "N assertions" without that denominator is what let a green number imply coverage it did not
  // have, so the line below always carries both halves, computed here from the run and nowhere else.
  const exitOnly = results.filter((r) => r.assertions.length === 0);
  const statedScripts = results.filter((r) => (r.stated?.count || 0) > 0);
  const statedCount = statedScripts.reduce((n, r) => n + r.stated.count, 0);
  // The number the owner is owed is how many assertions actually ran, whatever shape the script said it
  // in. The two populations have to be disjoint, and they were not: a converted script prints its PASS
  // lines AND states the same number in its ##GATE## line (the identity check compares the two), so
  // adding both counted every converted script twice - guards.mjs alone showed 120 executed for 60
  // assertions. Each script now enters the total from exactly one side: its gate line if it has one,
  // its printed lines otherwise. The scripts that state nothing are named rather than folded in: an
  // unknown must never be added into a total.
  const gated = results.filter((r) => r.stated && r.stated.shape === '##GATE##');
  const printedGated = gated.reduce((n, r) => n + r.assertions.length, 0);
  const printedUngated = results.filter((r) => !(r.stated && r.stated.shape === '##GATE##')).reduce((n, r) => n + r.assertions.length, 0);
  const ungatedPrinters = results.filter((r) => r.assertions.length && !(r.stated && r.stated.shape === '##GATE##')).length;
  const executedCount = printedUngated + statedCount;
  const statesNothing = results.filter((r) => r.assertions.length === 0 && !(r.stated?.count > 0));
  // A script that reports only a summary line is self-reported and nothing can check it from outside:
  // the harness verifies the shape, not that the number is honest. Printing how many scripts are in
  // that position keeps the blind spot visible, and a jump in it means someone started reporting
  // instead of asserting.
  const summaryOnly = results.filter((r) => r.assertions.length === 0 && r.stated?.count > 0);
  const printCount = (n) => n.toLocaleString('en-US');

  const tapCases = results.filter((r) => r.protocol === 'tap').reduce((n, r) => n + (r.stated && r.stated.count || 0), 0);
  const unconverted = results.filter((r) => r.protocol === null);
  const unconvertedWeight = unconverted.reduce((n, r) => n + (r.stated && r.stated.count || 0), 0);
  const belowFloor = results.filter((r) => r.floorShort).map((r) => r.script);
  const summary = [
    `scripts: ${plan.length}`,
    `timed out: ${timedOut.length ? timedOut.join(', ') : 'none'}`,
    `harness retries (port taken): ${retried.length ? retried.join(', ') : 'none'}`,
    `assertions executed: ${printCount(executedCount)} (${assertionFails} failing) = ${printCount(printedUngated)} printed line by line by ${ungatedPrinters} scripts + ${printCount(statedCount)} stated in a summary or gate line by ${statedScripts.length} scripts (${gated.length} converted scripts print ${printCount(printedGated)} lines and state the same number, so they are counted once, from their gate line); scripts that state no number at all: ${statesNothing.length ? statesNothing.map((r) => path.basename(r.script)).join(', ') : 'none'}`,
    `assertions printed: ${printCount(assertionCount)} (${assertionFails} failing) by ${results.length - exitOnly.length} of ${results.length} scripts; ${exitOnly.length} scripts print no line-by-line assertions${exitOnly.length ? ': ' + exitOnly.map((r) => path.basename(r.script)).join(', ') : ''}`,
    `${results.filter((r) => r.ok).length} scripts exited zero; ${printCount(assertionCount)} assertions printed line by line; ${printCount(statedCount)} assertions a script states in one summary line (${statedScripts.length} of ${results.length} scripts${statedScripts.length ? ': ' + statedScripts.map((r) => path.basename(r.script) + ' (' + r.stated.shape + ')').join(', ') : ''})`,
    `counting rule: a line is an assertion if its first word is PASS/pass/ok/success (pass), or FAIL/FAILED/FAILURE/ERROR/HOLE/BROKEN/NOT OK (fail, case-insensitive), or it opens with ✓ ✔ (pass) or ✗ ✘ × ✖ ✕ (fail); TAP ok/not ok N - name too; a summary line is counted separately, never added to that number`,
    `scripts that report only a summary line, with no assertion lines to check them against: ${summaryOnly.length}${summaryOnly.length ? ': ' + summaryOnly.map((r) => path.basename(r.script) + ' (' + r.stated.count + ')').join(', ') : ''}`,
    `protocol: ${protocolRun} of ${plan.length} scripts report their count through the assertion helper (##GATE##), ${tapRun} through a node:test tap block; the rest are still judged on the summary they type`,
    // Two populations, each printed with its denominator and never summed: a node:test case is not an
    // assertion and adding the two would be the lie this whole exercise exists to stop.
    `checks: ${printCount(executedCount)} across ${results.filter((r) => r.assertions.length || (r.stated && r.stated.count)).length} scripts (${printCount(printedUngated)} printed line by line, ${printCount(statedCount)} stated in a summary or gate line)`,
    `cases: ${printCount(tapCases)} across ${tapRun} node:test files (TAP "# tests"; the assertions inside a test are not countable from outside the file)`,
    `unconverted: ${unconverted.length} of ${results.length} entries, ${printCount(unconvertedWeight)} checks stated by themselves (no ##GATE## line, no tap block: the number they print about themselves is the only thing there is)`,
    `entries below their floor: ${belowFloor.length ? belowFloor.join(', ') : 'none'}`,
    `failures: ${requiredFailures.length ? requiredFailures.map((r) => r.script + (r.reason ? ` (${r.reason})` : '')).join(', ') : 'none'}`,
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
      assertions_executed: executedCount,
      scripts_stating_no_number: statesNothing.map((r) => r.script),
      assertion_failures: assertionFails,
      scripts_total: results.length,
      scripts_printing_assertions: results.length - exitOnly.length,
      scripts_exit_code_only: exitOnly.map((r) => r.script),
      assertions_in_summary_lines: statedCount,
      scripts_asserting_in_summary_lines: statedScripts.map((r) => r.script),
      leftover_files: added,
      scripts: results.map((r) => ({
        script: r.script, tier: r.tier, protocol: r.protocol, ok: r.ok, status: r.status, seconds: r.seconds,
        assertions: r.assertions.length,
        stated: (r.stated && r.stated.count) || 0,
        cases: r.protocol === 'tap' ? ((r.stated && r.stated.count) || 0) : null,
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
