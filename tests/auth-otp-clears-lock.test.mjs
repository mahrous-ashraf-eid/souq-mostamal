// A code proves the phone belongs to whoever is signing in, so it must also clear a PIN lock.
//
// Before this, ten wrong PINs from a stranger locked the number for fifteen minutes, and signing in
// with the OTP succeeded without touching the lock: the owner got a session but was still locked out
// of the PIN path, and the row that proved a stranger had been guessing stayed in the table.
//
// The last assertion here is the cleanup: /api/auth/otp/confirm used to carry its own copy of the
// code check. It calls verifyOtpCode now, so there is one implementation, and this test proves the
// confirm path still refuses a wrong code and a reused one.
import { spawn } from 'node:child_process';
import { spawnServerOnce, stopServer } from '../test/helpers/free-port.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-otplock-'));
let BASE = ''; // set by spawnServerOnce: the child announces its own port and proves its boot id
let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

const { child: p, base } = await spawnServerOnce({ spawn, env: { SOUQ_TRUST_PROXY: '1', SOUQ_DATA_DIR: dir, SOUQ_DB: path.join(dir, 't.db'), SOUQ_DEMO_CODES: '1', NODE_ENV: 'test' } });
BASE = base; // any assertion below now runs against a server this script started and proved
const dbFile = path.join(dir, 't.db');

let ipSeq = 0;
const nextIp = () => `203.0.113.${(ipSeq++ % 250) + 1}`;
const post = (path_, body, ip = nextIp()) => fetch(BASE + path_, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })
  .then(async (r) => ({ s: r.status, d: await r.json().catch(() => ({})) }));
const lockRows = (phone) => { const db = new Database(dbFile, { readonly: true }); const n = db.prepare('SELECT COUNT(*) AS n FROM login_locks WHERE phone=?').get(phone).n; db.close(); return n; };

const phone = '01199949001';
const otp = await post('/api/auth/otp/start', { phone });
const reg = await post('/api/auth/register', { name: 'OTP Lock', phone, pin: '482913', code: otp.d.demo_code });
ok('account created', reg.s === 201, JSON.stringify(reg.d));

// --- lock it the way a stranger would: ten wrong PINs, each from its own address -----------------
for (let i = 0; i < 10; i++) await post('/api/auth/login', { phone, pin: '0000' });
ok('ten wrong PINs leave a lock row', lockRows(phone) === 1, `${lockRows(phone)} rows`);
const locked = await post('/api/auth/login', { phone, pin: '482913' });
ok('and the correct PIN is refused while locked', locked.s === 429, `${locked.s} ${JSON.stringify(locked.d)}`);

// --- the owner signs in with a code -----------------------------------------------------------------
const fresh = await post('/api/auth/otp/start', { phone });
const wrong = await post('/api/auth/otp/confirm', { phone, code: '0000' });
ok('a wrong code is still refused', wrong.s === 400, `${wrong.s} ${JSON.stringify(wrong.d)}`);
const good = await post('/api/auth/otp/confirm', { phone, code: fresh.d.demo_code });
ok('the right code signs in', good.s === 200 && typeof good.d.token === 'string', `${good.s} ${JSON.stringify(good.d).slice(0, 120)}`);

// --- and the lock is gone ---------------------------------------------------------------------------
ok('signing in with a code clears the lock row', lockRows(phone) === 0, `${lockRows(phone)} rows left`);
const after = await post('/api/auth/login', { phone, pin: '482913' });
ok('the correct PIN works again straight away', after.s === 200, `${after.s} ${JSON.stringify(after.d).slice(0, 120)}`);

// --- the confirm path still refuses a reused code (one implementation, one set of rules) -----------
const reuse = await post('/api/auth/otp/confirm', { phone, code: fresh.d.demo_code });
ok('a code cannot be used twice', reuse.s === 400, `${reuse.s} ${JSON.stringify(reuse.d)}`);

// --- the dead branch is gone: one implementation of the code check ----------------------------------
// The spec asked for one implementation of the code check. There are three 4-digit checks in the
// file and only one of them is this flow: the registration code and the phone-verification code are
// different flows with their own rows. So the assertion is scoped to the handler that was duplicated.
const src = fs.readFileSync('server/index.js', 'utf8');
const start = src.indexOf("app.post('/api/auth/otp/confirm'");
const end = src.indexOf('app.post(', start + 10);
const confirmSrc = src.slice(start, end > start ? end : src.length);
// Both of these read the handler's SOURCE, not its behaviour - QA read the labels and was right that
// they promised more. What they can honestly claim is what they check: that the handler calls the one
// shared function, and that no copy of the 4-digit pattern is in it. The behaviour they protect is
// covered above ("a code cannot be used twice" and the confirm round trip); this pair exists to catch
// a second implementation being reintroduced, which only the source can show.
ok('otp/confirm source calls the one shared verifyOtpCode (a source claim, not a behaviour)', /verifyOtpCode\(\s*phone\s*,\s*code\s*\)/.test(confirmSrc), 'no call found');
ok('and its source carries no copy of the 4-digit check (a source claim, not a behaviour)', !/\^\\d\{4\}\$/.test(confirmSrc), 'a copy is still there');

p.kill();
gate.report();
process.exit(fail ? 1 : 0);
