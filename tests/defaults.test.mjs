// The defaults that will actually run in production, measured with nothing set but the paths.
//
// QA raised IP_FAIL_LIMIT from 30 to 100000 and nothing turned red: tests/auth-ip-limit.test.mjs sets
// its own limit through SOUQ_LOGIN_IP_LIMIT, so it guards the branch and never touches the shipped
// value. Nearly every security test sets the env it tests, so a permissive default could ship behind a
// fully green suite.
//
// This file cannot run under the harness's injected environment: test/with-server.cjs hands every
// script SOUQ_SIGNUP_LIMIT=10000, SOUQ_API_LIMIT=100000, SOUQ_TOTP_WINDOW=5,
// SOUQ_DONATE_MIN_AGE_DAYS=0 and SOUQ_DONATE_ACTIVE_CAP=20. So it builds its own environment from an
// allowlist, checks the allowlist for a security key before it starts anything, and spawns the server
// itself.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort, stopServer } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

// --- the environment: an allowlist, and a self-check on it ----------------------------------------
const ALLOW = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'TZ'];
const SECURITY_KEY = /^SOUQ_(API_LIMIT|API_WINDOW|SIGNUP|TERM|OTP_|TOTP_|DONATE_MIN|LOCK|LOGIN_|HASH_)/;
const buildEnv = (dir) => {
  const env = {};
  for (const k of ALLOW) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.NODE_ENV = 'production';
  env.SOUQ_DB = path.join(dir, 'souq.db');
  env.SOUQ_DATA_DIR = path.join(dir, 'data');
  // production refuses to boot on an empty database without a first admin, which is a guard worth
  // keeping: these two are the bootstrap identity, not a limit, and they are not on the security list.
  env.SOUQ_ADMIN_PHONE = '01122233445';
  env.SOUQ_ADMIN_PIN = '246813';
  return env;
};
const env0 = buildEnv(fs.mkdtempSync(path.join(os.tmpdir(), 'souq-defaults-')));
const injected = Object.keys(env0).filter((k) => SECURITY_KEY.test(k));
ok('the environment this test spawns with carries no security override', injected.length === 0, injected.join(','));
ok('and it is a real allowlist, not a filtered copy of process.env', Object.keys(env0).every((k) => ALLOW.includes(k) || ['NODE_ENV', 'SOUQ_DB', 'SOUQ_DATA_DIR', 'SOUQ_ADMIN_PHONE', 'SOUQ_ADMIN_PIN'].includes(k)), Object.keys(env0).join(','));

// --- the constants, read out of the source that runs ---------------------------------------------
const src = fs.readFileSync(path.join(process.cwd(), 'server', 'index.js'), 'utf8');
const fromSource = (re, what) => { const m = re.exec(src); if (!m) { ok(`could not find ${what} in the source`, false, String(re)); return NaN; } return Number(m[1]); };
const IP_LIMIT = fromSource(/const IP_FAIL_LIMIT = Number\(process\.env\.SOUQ_LOGIN_IP_LIMIT\) \|\| (\d+)/, 'IP_FAIL_LIMIT');
const LOCK_MAX = fromSource(/const LOCK_MAX = Number\(process\.env\.SOUQ_LOGIN_LOCK_MAX\) \|\| (\d+)/, 'LOCK_MAX');
const HASH_CONCURRENCY = fromSource(/const HASH_CONCURRENCY = Number\(process\.env\.SOUQ_HASH_CONCURRENCY\) \|\| (\d+)/, 'HASH_CONCURRENCY');
const HASH_QUEUE_MAX = fromSource(/const HASH_QUEUE_MAX = Number\(process\.env\.SOUQ_HASH_QUEUE_MAX\) \|\| (\d+)/, 'HASH_QUEUE_MAX');
const API_MAX = fromSource(/const API_MAX = Number\(process\.env\.SOUQ_API_LIMIT\) \|\| (\d+)/, 'API_MAX');
const SIGNUP_MAX = fromSource(/hits > \(Number\(process\.env\.SOUQ_SIGNUP_LIMIT\) \|\| (\d+)\)/, 'the sign-up limit');
const TOTP_WINDOW = fromSource(/const TOTP_WINDOW = Number\(process\.env\.SOUQ_TOTP_WINDOW \|\| (\d+)\)/, 'TOTP_WINDOW');
const OTP_IP_MAX = fromSource(/const OTP_IP_MAX = Number\(process\.env\.SOUQ_OTP_IP_MAX \|\| (\d+)\)/, 'OTP_IP_MAX');
const DONATE_AGE = fromSource(/const DONATE_MIN_AGE_DAYS = envNumber\('SOUQ_DONATE_MIN_AGE_DAYS', (\d+)\)/, 'DONATE_MIN_AGE_DAYS');

ok('IP_FAIL_LIMIT default is 30', IP_LIMIT === 30, String(IP_LIMIT));
ok('LOCK_MAX default is 50000', LOCK_MAX === 50000, String(LOCK_MAX));
ok('sign-up limit default is 8 per address per hour', SIGNUP_MAX === 8, String(SIGNUP_MAX));
ok('API limit default is 600 per minute', API_MAX === 600, String(API_MAX));
ok('donate minimum account age default is 3 days', DONATE_AGE === 3, String(DONATE_AGE));
ok('TOTP window default is 1 step', TOTP_WINDOW === 1, String(TOTP_WINDOW));
ok('OTP per-address ceiling default is 20', OTP_IP_MAX === 20, String(OTP_IP_MAX));
ok('hash concurrency default is small', HASH_CONCURRENCY >= 1 && HASH_CONCURRENCY <= 8, String(HASH_CONCURRENCY));
ok('hash queue default is bounded', HASH_QUEUE_MAX <= 200, String(HASH_QUEUE_MAX));

// the hash cost is a security property: written down, exported, and passed at every call site
const dbSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'db.js'), 'utf8');
const params = /export const SCRYPT_PARAMS = Object\.freeze\(\{ N: (\d+), r: (\d+), p: (\d+), maxmem:/.exec(dbSrc);
ok('the scrypt cost is explicit rather than the runtime default', !!params, 'no SCRYPT_PARAMS');
ok('and it is the standard cost (N=16384, r=8, p=1)', !!params && params[1] === '16384' && params[2] === '8' && params[3] === '1', params ? params.slice(1, 4).join(',') : '');
ok('every scrypt call passes it (no bare scrypt without parameters)', !/crypto\.scrypt(?:Sync)?\([^)]*,\s*32\s*[,)]/.test(dbSrc), 'a call still uses the bare default');

// --- server A: the login, sign-up and code ceilings, on the shipped defaults ----------------------
// A raw spawn, not spawnServerOnce: the helper forces SOUQ_TEST_HARNESS=1 over the caller's env, and
// the ABSENCE of the boot_id field on a production-shaped boot is one of the things this file proves.
// Readiness is /api/health plus the child still being alive; ownership of the port cannot be proven by
// boot id here by definition, which is why this file also asserts the field is gone.
async function rawBoot(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: process.cwd(), env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d.toString(); });
  child.stdout.on('data', () => { });
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`child exited ${child.exitCode}: ${err.slice(-600)}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return { child, base: `http://127.0.0.1:${port}`, port }; } catch { }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no answer on ${port}: ${err.slice(-600)}`);
}
const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-defaults-a-'));
const A = await rawBoot(buildEnv(dirA));
const post = (p, body) => fetch(A.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status).catch(() => 0);

const meta = await fetch(A.base + '/api/meta').then((r) => r.json()).catch(() => ({}));
ok('the shipped server reports its rate limits ON (the test escape hatch is provably not in effect)', meta.rate_limits === 'on', String(meta.rate_limits));
ok('a production-shaped boot does not publish a boot_id at all', !('boot_id' in meta), JSON.stringify(Object.keys(meta).filter((k) => /boot/i.test(k))));

const signups = [];
for (let i = 0; i < SIGNUP_MAX + 1; i++) signups.push(await post('/api/auth/register', { name: 'D', phone: `015${String(10000000 + i)}`, pin: '482913', code: '000000' }));
ok(`nine sign-ups from one address: the ${SIGNUP_MAX + 1}th is refused`, signups.slice(0, SIGNUP_MAX).every((s) => s !== 429) && signups[SIGNUP_MAX] === 429, signups.join(','));

const otps = [];
for (let i = 0; i < OTP_IP_MAX + 1; i++) otps.push(await post('/api/auth/otp/start', { phone: `016${String(20000000 + i)}` }));
ok(`the ${OTP_IP_MAX + 1}th code start from one address is refused`, otps.slice(0, OTP_IP_MAX).every((s) => s !== 429) && otps[OTP_IP_MAX] === 429, otps.join(','));

const logins = [];
for (let i = 0; i < IP_LIMIT + 5; i++) logins.push(await post('/api/auth/login', { phone: `0118888${String(1000 + i)}`, pin: '0000' }));
const firstBlocked = logins.indexOf(429);
ok('failed sign-ins from one address are blocked at the shipped default', firstBlocked > -1 && Math.abs(firstBlocked - IP_LIMIT) <= 2, `first 429 at ${firstBlocked}, default ${IP_LIMIT}`);
await stopServer(A.child);

// --- server B: the API ceiling, on a fresh window -------------------------------------------------
const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-defaults-b-'));
const B = await rawBoot(buildEnv(dirB));
let served = 0, blockedAt = -1;
for (let i = 0; i < API_MAX + 1; i++) {
  const r = await fetch(B.base + '/api/meta').catch(() => ({ status: 0 }));
  if (r.status === 429) { blockedAt = i; break; }
  if (r.status === 200) served++;
}
// the readiness probes from spawnServerOnce already spent a few requests in this same window
ok('the API ceiling blocks a single address inside one window, at the shipped default', blockedAt > -1, `no 429 in ${API_MAX + 1} requests`);
ok('and it blocks near the stated default, not somewhere else', blockedAt > -1 && blockedAt >= API_MAX - 8 && blockedAt <= API_MAX + 1, `blocked at request ${blockedAt}, default ${API_MAX}, ${served} served`);
await stopServer(B.child);

fs.rmSync(dirA, { recursive: true, force: true });
fs.rmSync(dirB, { recursive: true, force: true });
gate.report();
process.exit(fail ? 1 : 0);
