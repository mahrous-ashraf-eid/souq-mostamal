// One address must not be able to walk the whole phone-number space.
//
// The per-phone lock (ten wrong PINs) and the per-phone+IP counter (five a minute) both key on the
// phone, so an attacker who changes the number every time never touches either of them: twelve
// different numbers from one address produced zero 429s. This adds a counter keyed on the address
// alone. It counts FAILED attempts only - twenty people signing in correctly from one cafe in the
// same minute must all get through, and the CPU is protected by the hash slot, not by this counter.
import { spawn } from 'node:child_process';
import { spawnServerOnce, stopServer } from '../test/helpers/free-port.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-ipfails-'));
let BASE = ''; // set by spawnServerOnce: the child announces its own port and proves its boot id
let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

const LIMIT = 30;
const { child: p, base } = await spawnServerOnce({ spawn, env: { SOUQ_TRUST_PROXY: '1', SOUQ_DATA_DIR: dir, SOUQ_DB: path.join(dir, 't.db'), SOUQ_DEMO_CODES: '1', NODE_ENV: 'test' } });
BASE = base; // any assertion below now runs against a server this script started and proved

const post = (path_, body, ip) => fetch(BASE + path_, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })
  .then(async (r) => ({ s: r.status, d: await r.json().catch(() => ({})) }));

// --- a real account, to sign in correctly with ---------------------------------------------------
const phone = '01199959001';
const otp = await post('/api/auth/otp/start', { phone }, '192.0.2.10');
const reg = await post('/api/auth/register', { name: 'IP Test', phone, pin: '482913', code: otp.d.demo_code }, '192.0.2.10');
ok('account created to sign in with', reg.s === 201, JSON.stringify(reg.d));

// --- twenty correct sign-ins from one address, in one minute, must all pass ----------------------
const good = [];
for (let i = 0; i < 20; i++) good.push((await post('/api/auth/login', { phone, pin: '482913' }, '192.0.2.20')).s);
ok('twenty correct sign-ins from one address all get through', good.every((s) => s === 200), good.join(','));

// --- the same address then guessing: the per-address counter is the one that fires --------------
// Each attempt uses a different number, so the phone|IP counter never reaches five for any one of
// them and the per-phone lock never reaches ten. Only the address counter can answer here.
const bad = [];
for (let i = 0; i < LIMIT + 6; i++) bad.push(await post('/api/auth/login', { phone: `0119995${String(8000 + i)}`, pin: '0000' }, '192.0.2.30'));
const firstBlocked = bad.findIndex((r) => r.s === 429);
console.log(`guesses from one address: ${bad.filter((r) => r.s === 401).length} answered 401, blocked from attempt ${firstBlocked + 1}`);
// Any 429 used to satisfy this label, and the server has a second 429 (the busy path: "too many
// attempts, try again in a minute"). The address block is the one that says so, so the body is checked.
ok('one address guessing many different numbers is blocked, for the address reason',
  firstBlocked > -1 && /too many failed sign-ins from this connection/.test(String(bad[firstBlocked]?.d?.error)),
  `first 429 at ${firstBlocked + 1}: ${JSON.stringify(bad[firstBlocked]?.d)}`);
ok('and it is not blocked before its allowance', bad.slice(0, LIMIT).every((r) => r.s === 401), bad.slice(0, LIMIT).map((r) => r.s).join(','));
const blocked = await post('/api/auth/login', { phone: '01199959002', pin: '0000' }, '192.0.2.30');
ok('the blocked address stays blocked for the next number it tries', blocked.s === 429 && /too many failed sign-ins/.test(String(blocked.d.error)), JSON.stringify(blocked.d));

// --- another address is unaffected ---------------------------------------------------------------
const other = await post('/api/auth/login', { phone, pin: '482913' }, '192.0.2.40');
ok('a different address still signs in normally', other.s === 200, `${other.s} ${JSON.stringify(other.d)}`);

// --- a correct sign-in is not counted, even from the address that was guessing -------------------
// The window is a minute, so this only holds once the block expires; instead assert the structural
// half from the other side: the address that signed in correctly twenty times was never blocked.
const stillFine = await post('/api/auth/login', { phone, pin: '482913' }, '192.0.2.20');
ok('the address that signed in correctly is still not blocked', stillFine.s === 200, `${stillFine.s}`);

p.kill();
gate.report();
process.exit(fail ? 1 : 0);
