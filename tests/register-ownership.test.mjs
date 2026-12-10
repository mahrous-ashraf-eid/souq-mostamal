// Signing up with a phone number is a claim of ownership. These checks prove the claim has to be
// proven before the account exists, and that one person's code cannot be used for another's number.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-own-'));
const port = await freePort();  // the OS picks a free port; a random range collided
const env = {
  ...process.env, PORT: String(port),
  SOUQ_DB: path.join(dir, 'souq.db'), SOUQ_DATA_DIR: path.join(dir, 'data'),
  SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1',
  SOUQ_SIGNUP_LIMIT: '1000', SOUQ_API_LIMIT: '100000',
};
const child = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;
const call = async (p, m = 'GET', b, tok) => {
  const headers = {};
  if (b) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(base + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch { }
  return { s: r.status, j };
};
const codeFor = async (phone) => {
  const r = await call('/api/auth/otp/start', 'POST', { phone });
  return r.j?.demo_code || null;
};

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${base}/api/meta`)).ok; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  ok('server started', up);

  if (up) {
    const p1 = '01111110001';
    // 1) no code at all: refused, and told where to get one
    const noCode = await call('/api/auth/register', 'POST', { name: 'محتال', phone: p1, pin: '482916' });
    ok('register without a code is refused', noCode.s === 400 && /code is required/.test(noCode.j?.error || ''), JSON.stringify(noCode.j));
    ok('the refusal says where the code comes from', /otp\/start/.test(noCode.j?.next || ''), JSON.stringify(noCode.j));
    ok('no account was created', (await call('/api/auth/login', 'POST', { phone: p1, pin: '482916' })).s === 401);

    // 2) a code that belongs to a different number
    const ownCode = await codeFor('01111110002');
    const stolen = await call('/api/auth/register', 'POST', { name: 'محتال', phone: p1, pin: '482916', code: ownCode });
    ok('a code issued for another number is refused', stolen.s === 400, JSON.stringify(stolen.j));
    ok('still no account', (await call('/api/auth/login', 'POST', { phone: p1, pin: '482916' })).s === 401);

    // 3) a wrong code
    await codeFor(p1);
    const wrong = await call('/api/auth/register', 'POST', { name: 'محتال', phone: p1, pin: '482916', code: '0000' });
    ok('a wrong code is refused', wrong.s === 400 && wrong.j?.error === 'wrong code', JSON.stringify(wrong.j));

    // 4) five wrong guesses kill the code, so the right one no longer works
    const rightCode = await codeFor('01111110003');
    for (let i = 0; i < 5; i++) await call('/api/auth/register', 'POST', { name: 'محتال', phone: '01111110003', pin: '482916', code: '0001' });
    const afterBurn = await call('/api/auth/register', 'POST', { name: 'صاحب الرقم', phone: '01111110003', pin: '482916', code: rightCode });
    // `!== 201` accepted a 500 or a 429 as proof the code died. The code row is deleted on the fifth
    // wrong guess, so the right code then answers exactly "wrong code" - that is the behaviour claimed.
    ok('five wrong guesses kill the code: the right code then answers wrong code', afterBurn.s === 400 && afterBurn.j?.error === 'wrong code', JSON.stringify(afterBurn.j));

    // 5) the real owner, with the code sent to their own phone
    const goodCode = await codeFor(p1);
    const good = await call('/api/auth/register', 'POST', { name: 'صاحب الرقم', phone: p1, pin: '482916', code: goodCode });
    ok('the owner registers with the code from their phone', good.s === 201, JSON.stringify(good.j));
    ok('the session works', (await call('/api/me', 'GET', null, good.j?.token)).s === 200);

    // 6) single use: the same code cannot register a second account
    const replay = await call('/api/auth/register', 'POST', { name: 'محتال', phone: p1, pin: '482916', code: goodCode });
    ok('the code is single use', replay.s === 400, JSON.stringify(replay.j));

    // 7) someone else's existing number cannot be taken over
    const takeoverCode = await codeFor(p1);
    const takeover = await call('/api/auth/register', 'POST', { name: 'محتال', phone: p1, pin: '482917', code: takeoverCode });
    ok('a registered number is not taken over by a second sign-up', takeover.s === 409, JSON.stringify(takeover.j));

    // 8) the sign-in path is untouched: a code still logs in.
    // A fresh number, because one phone may only ask for three codes per ten minutes and p1 has used
    // all three above (which is itself the per-phone ceiling working).
    const p2 = '01111110005';
    const c1 = await codeFor(p2);
    const made = await call('/api/auth/register', 'POST', { name: 'صاحب رقم تاني', phone: p2, pin: '482918', code: c1 });
    ok('a second owner registers normally', made.s === 201, JSON.stringify(made.j).slice(0, 120));
    const loginCode = await codeFor(p2);
    const login = await call('/api/auth/otp/confirm', 'POST', { phone: p2, code: loginCode });
    ok('the code still signs the owner in', login.s === 200 && !!login.j?.token, JSON.stringify(login.j).slice(0, 120));
  }
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
