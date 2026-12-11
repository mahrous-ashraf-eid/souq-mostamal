// The login path must not tell a stranger which phone numbers have accounts.
//
// Before this test existed, /api/auth/login wrote the lock row only for a registered number
// (index.js:391 `if (u) ...`), so after ten wrong PINs a registered number answered
// 429 "account temporarily locked" in ~2ms, an unknown number answered 401 "wrong phone or pin" in
// ~40ms, and login_locks held a row for one and nothing for the other. That is three independent
// signals for one question: "is this number registered?".
//
// Every assertion below is about behaviour a stranger can observe from outside, plus the row that
// makes the lock real. Timing assertions compare two states on this machine in this run and are
// written as ratios, never against a number typed into the file.
import { spawn } from 'node:child_process';
import { spawnServerOnce, stopServer } from '../test/helpers/free-port.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-enum-'));
let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a, b) => (a > b ? (a - b) / b : (b - a) / b);

// A free port from the OS, and ownership proven: the server is started with a SOUQ_BOOT_ID that no
// other process can know, /api/meta echoes it, and spawnServerOnce refuses a server that answers with
// anything else. A fixed port (3795 here, 3796 below) meant the verdict depended on who held it: a
// foreign server answered a broken copy and it still read green.
async function startServer(extraEnv = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-enum-'));
  const { child, base, port } = await spawnServerOnce({ spawn, env: { SOUQ_TRUST_PROXY: '1', SOUQ_DATA_DIR: d, SOUQ_DB: path.join(d, 't.db'), SOUQ_DEMO_CODES: '1', NODE_ENV: 'test', ...extraEnv } });
  return { p: child, dbFile: path.join(d, 't.db'), base, port };
}

let BASE = '';
const { p: srv, dbFile, base: base1 } = await startServer();
BASE = base1;
// Every attempt comes from its own address. The 5-per-minute counter is keyed phone|ip, so a single
// address would answer 429 "too many attempts" on the sixth try and the per-phone lock would never be
// reached: the test would then be measuring the wrong branch, which is exactly the mistake this file
// exists to catch. A distinct X-Forwarded-For per attempt makes the per-phone lock the only thing
// that can fire, which is what the spec calls "ten attempts, then one more from a new address".
let ipSeq = 0;
const nextIp = () => `203.0.113.${(ipSeq++ % 250) + 1}`;
const post = (p, b, ip = nextIp()) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(b) })
  .then(async (r) => ({ s: r.status, d: await r.json().catch(() => ({})), t: 0 }));
const postTimed = async (p, b, ip = nextIp()) => { const t0 = process.hrtime.bigint(); const r = await post(p, b, ip); return { ...r, t: Number(process.hrtime.bigint() - t0) / 1e6 }; };
const lockRows = () => { const db = new Database(dbFile, { readonly: true }); const n = db.prepare('SELECT COUNT(*) AS n FROM login_locks').get().n; const rows = db.prepare('SELECT phone, count, reset_at FROM login_locks').all(); db.close(); return { n, rows }; };

// --- a real registered number, created the way the product creates one -------------------------
const known = '01199999001';
const unknown = '01199999002';
const otp = await post('/api/auth/otp/start', { phone: known });
const reg = await post('/api/auth/register', { name: 'Enum Test', phone: known, pin: '482913', code: otp.d && otp.d.demo_code });
ok('registered a number to compare against', reg.s === 201, JSON.stringify(reg.d));

// --- ten wrong PINs on each number -------------------------------------------------------------
for (let i = 0; i < 10; i++) await post('/api/auth/login', { phone: known, pin: '0000' });
for (let i = 0; i < 10; i++) await post('/api/auth/login', { phone: unknown, pin: '0000' });

const rowsAfter = lockRows();
const rowKnown = rowsAfter.rows.find((r) => r.phone === known);
const rowUnknown = rowsAfter.rows.find((r) => r.phone === unknown);
ok('the registered number has a lock row', !!rowKnown, JSON.stringify(rowsAfter.rows));
// Changed 10 Dec 2026. This used to assert that an unknown number also got a row, because the row was
// the thing that made its 429 identical to a real account's. The security review showed the row was
// worse than the problem: writing a row for every well-formed number, then evicting the oldest at the
// ceiling, let sixty requests with made-up numbers push a real account's lock out and unlock it. The
// store is now split - real accounts in the database, never evicted; unknown numbers in a bounded
// in-memory map with the same window and the same answer. So the row assertion is replaced by what
// actually has to hold: the unknown number is locked exactly like the registered one, and it adds no
// row to the table.
ok('an unknown but well-formed number adds no lock row', !rowUnknown, JSON.stringify(rowsAfter.rows));
ok('the registered lock row holds the count and a future reset',
  !!rowKnown && rowKnown.count >= 10 && rowKnown.reset_at > Date.now(), JSON.stringify(rowKnown));

const lockedKnown = await post('/api/auth/login', { phone: known, pin: '0000' });
const lockedUnknown = await post('/api/auth/login', { phone: unknown, pin: '0000' });
ok('a locked number answers 429', lockedKnown.s === 429, JSON.stringify(lockedKnown.d));
ok('and the reason is the lock, not the per-minute throttle', /temporarily locked/.test(String(lockedKnown.d.error)), JSON.stringify(lockedKnown.d));
ok('an unknown locked number answers the same status', lockedKnown.s === lockedUnknown.s, `${lockedKnown.s} vs ${lockedUnknown.s}`);
ok('and the same body, word for word', JSON.stringify(lockedKnown.d) === JSON.stringify(lockedUnknown.d), `${JSON.stringify(lockedKnown.d)} vs ${JSON.stringify(lockedUnknown.d)}`);

// --- the 429 must not be the fast path ----------------------------------------------------------
// Measured 10 Dec on an idle box, 100 samples per branch, with a counter inside the server process:
// every branch pays exactly ONE scrypt (medians 34.0 / 33.9 / 33.4ms, ratios 1.00 and 0.98). But ~15-17%
// of requests land in a second latency mode at twice the base (62-118ms), on the branch that does zero
// database writes as much as the others, so it is the machine and not the code. A median over 30 samples
// sits in whichever mode holds the middle, which is why these two assertions flipped 0/1/2 failures
// across four runs of unchanged code.
//
// So the oracle guard is now the property itself: count the hashes. A branch that skips the hash is an
// oracle and one that pays two is a bug, whatever the machine is doing. The timing check stays as a wide
// net on p25 (the clean peak was 32.4-33.1ms across all three branches) with 100 samples, and the old
// 10% / 35% thresholds are gone because the statistic they measured could not hold here.
const scryptCalls = async () => {
  const r = await fetch(`${BASE}/api/meta`);
  const d = await r.json().catch(() => ({}));
  return d.scrypt_calls;
};
const scryptStart = await scryptCalls();
ok('the server publishes its scrypt count to the harness (/api/meta scrypt_calls)', Number.isInteger(scryptStart),
  `${JSON.stringify(scryptStart)} - run this under test/with-server.cjs, which sets SOUQ_TEST_HARNESS and SOUQ_BOOT_ID`);
const scryptFor = async (phone) => {
  const a = await scryptCalls();
  await post('/api/auth/login', { phone, pin: '0000' });
  const b = await scryptCalls();
  return b - a;
};
ok('a locked registered number pays exactly one scrypt', (await scryptFor(known)) === 1);
ok('a locked unknown number pays exactly one scrypt', (await scryptFor(unknown)) === 1);
ok('a wrong PIN on an unknown number pays exactly one scrypt', (await scryptFor('01199998001')) === 1);

// p25 over 100 samples each: locked (429) against a wrong PIN that is not locked (401, a different
// number every time so the per-phone|IP lock never fires and both batches stay on their own branch).
const p25 = (a) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length * 0.25)]; };
const tk = [], tp = [];
for (let i = 0; i < 100; i++) {
  tk.push((await postTimed('/api/auth/login', { phone: known, pin: '0000' })).t);
  tp.push((await postTimed('/api/auth/login', { phone: `0119999${String(6000 + i)}`, pin: '0000' })).t);
}
const pk = p25(tk), pp = p25(tp);
const slow = Math.max(pk, pp), fast = Math.min(pk, pp);
console.log(`p25 locked ${pk.toFixed(1)}ms, p25 wrong-pin ${pp.toFixed(1)}ms, ratio ${(slow / fast).toFixed(2)}`);
ok('a locked reply and a wrong-PIN reply are within 3x at p25 (a branch that returns instantly or pays a second hash fails this)', slow / fast < 3, `locked ${pk.toFixed(1)}ms vs wrong-pin ${pp.toFixed(1)}ms (${(slow / fast).toFixed(2)}x)`);

// --- the shape check happens before anything is written ----------------------------------------
const before = lockRows().n;
const bad1 = await post('/api/auth/login', { phone: 'abc', pin: '0000' });
const bad2 = await post('/api/auth/login', { phone: '123', pin: '0000' });
const bad3 = await post('/api/auth/login', { phone: '0100000000', pin: '0000' });   // ten digits
ok('a malformed phone answers 400', bad1.s === 400 && bad2.s === 400 && bad3.s === 400, `${bad1.s},${bad2.s},${bad3.s}`);
ok('and writes no lock row', lockRows().n === before, `${before} -> ${lockRows().n}`);

srv.kill();
await new Promise((r) => setTimeout(r, 400));

// --- strangers cannot fill the table, and cannot push a real lock out of it ---------------------
// This replaces a ceiling test that passed while the bug was live: it only counted rows, and the bug
// was about WHICH row got deleted. The assertion now is the invariant the security review broke.
const CAP = 20;
const { p: srv2, dbFile: dbFile2, base: B2 } = await startServer({ SOUQ_LOGIN_LOCK_MAX: String(CAP) });
let ip2 = 0;
const post2 = (p, b) => fetch(B2 + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${(ip2++ % 250) + 1}` }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, d: await r.json().catch(() => ({})) }));

// a real account, locked by ten wrong PINs from ten addresses
const realPhone = '01199939001';
const otp2 = await post2('/api/auth/otp/start', { phone: realPhone });
await post2('/api/auth/register', { name: 'Real', phone: realPhone, pin: '482913', code: otp2.d.demo_code });
for (let i = 0; i < 10; i++) await post2('/api/auth/login', { phone: realPhone, pin: '0000' });
const lockedReal = await post2('/api/auth/login', { phone: realPhone, pin: '482913' });
ok('the real account is locked', lockedReal.s === 429, `${lockedReal.s} ${JSON.stringify(lockedReal.d)}`);

// sixty requests with made-up numbers, far past the ceiling
for (let i = 0; i < 60; i++) await post2('/api/auth/login', { phone: `0119999${String(1000 + i)}`, pin: '0000' });
const db2 = new Database(dbFile2, { readonly: true });
const n2 = db2.prepare('SELECT COUNT(*) AS n FROM login_locks').get().n;
const stillThere = db2.prepare('SELECT COUNT(*) AS n FROM login_locks WHERE phone=?').get(realPhone).n;
db2.close();
ok('sixty made-up numbers add no rows to the lock table', n2 === stillThere, `${n2} rows, ${stillThere} of them the real account`);
const stillLocked = await post2('/api/auth/login', { phone: realPhone, pin: '482913' });
ok('and the real account is still locked after them', stillLocked.s === 429, `${stillLocked.s} ${JSON.stringify(stillLocked.d)}`);
const fake = await post2('/api/auth/login', { phone: '01199990099', pin: '0000' });
ok('a made-up number still gets the ordinary wrong-PIN answer, not a lock', fake.s === 401, `${fake.s} ${JSON.stringify(fake.d)}`);

// The assertions above cannot fail while the store is split correctly, and they could not fail before
// the split either, because the eviction they were aimed at only ever ran on rows that no longer
// exist. A rule that can silently do nothing gets a structural assertion: the database write must be
// behind the `registered` flag, and nothing else may write that table from this path.
const src = fs.readFileSync('server/index.js', 'utf8');
const setBlock = src.slice(src.indexOf('set(phone, v, registered) {'), src.indexOf('delete(phone) {', src.indexOf('set(phone, v, registered) {')));
const insertIdx = setBlock.indexOf('INSERT INTO login_locks');
const guardIdx = setBlock.indexOf('if (registered)');
// QA read this label against its condition and was right: the first version checked the ORDER of
// `if (registered)` and the INSERT, so a write moved above the guard would keep the order and lose the
// protection. The condition is now containment: match braces from the guard and require the INSERT
// inside the block it opens.
const braceMatch = (text, openIdx) => {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
};
const guardOpen = guardIdx === -1 ? -1 : setBlock.indexOf('{', guardIdx);
const guardEnd = guardOpen === -1 ? -1 : braceMatch(setBlock, guardOpen);
ok('the lock row is written only for a number that has an account (the INSERT is inside the guard block)',
  guardOpen > -1 && guardEnd > guardOpen && insertIdx > guardOpen && insertIdx < guardEnd,
  `guard block ${guardOpen}..${guardEnd}, insert at ${insertIdx}`);
// The label used to say "no eviction left to run" while checking one block for one DELETE string.
// The claim is about the whole file: nothing deletes a lock row anywhere, so nothing can evict.
// The first attempt at this widening said "nothing in server/index.js deletes a lock row", and it was
// false: two legitimate deletes exist - the explicit per-number clear in delete(phone), and the sweep of
// rows whose reset_at has passed. Neither evicts a LIVE lock to make room, which is the claim. So the
// condition is: no DELETE in set(), and every DELETE in the file is one of those two shapes.
const lockDeletes = [...src.matchAll(/DELETE FROM login_locks[^\n]*/g)].map((m) => m[0]);
const evicting = lockDeletes.filter((d) => !/WHERE phone=\?/.test(d) && !/WHERE reset_at </.test(d));
ok('no live lock row is evicted: no DELETE in set(), and every DELETE is a per-number clear or the expired sweep',
  !/DELETE FROM login_locks/.test(setBlock) && lockDeletes.length > 0 && evicting.length === 0,
  `${lockDeletes.length} DELETEs in the file, evicting: ${evicting.join(' | ') || 'none'}`);
srv2.kill();

gate.report();
process.exit(fail ? 1 : 0);
