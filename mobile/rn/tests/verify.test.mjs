// «تحقق الموبايل», through src/verify-view.ts (the rules and every sentence) and src/api.ts (the two calls), then a
// real server where a code is asked for, refused once, and accepted.
//
//   node tests/verify.test.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = process.env.SOUQ_SERVER_DIR
  || [path.resolve(APP_DIR, '..', '..'), path.resolve(APP_DIR, '..', 'souq')]
    .find((d) => fs.existsSync(path.join(d, 'server', 'index.js')))
  || path.resolve(APP_DIR, '..', 'souq');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const eq = (n, got, want) => ok(n, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (p) => { try { return { ok: true, value: await p }; } catch (e) { return { ok: false, error: e }; } };

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-verify-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'verify-view.ts'),
  path.join(APP_DIR, 'src', 'arabic-count.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'verify-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
// Node's ESM loader wants the extension the TypeScript source leaves out
for (const f of ['verify-view.js']) {
  const fp = path.join(out, f);
  if (fs.existsSync(fp)) fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace(/from '\.\/([a-z-]+)'/g, "from './$1.js'"));
}
const view = await import(path.join(out, 'verify-view.js'));

// ---- which face the block shows ----
const st = (o) => view.verifyState({ hasUser: true, verified: false, started: false, ...o });
eq('a signed-out reader is asked to sign in', st({ hasUser: false }), 'signed-out');
eq('a verified account sees the badge and no button', st({ verified: true }), 'verified');
eq('an unverified account that has not asked yet sees the CTA', st({}), 'start');
eq('once a code is on its way it sees the code face', st({ started: true }), 'code');
eq('verified wins over a code that was already asked for', st({ verified: true, started: true }), 'verified');

// ---- the code itself ----
eq('letters are dropped', view.cleanCode('12ab3'), '123');
eq('more than four digits is cut', view.cleanCode('123456'), '1234');
eq('spaces and dashes are dropped', view.cleanCode(' 1-2 3 '), '123');
eq('an empty field is empty', view.cleanCode(''), '');
eq('four digits is complete', view.codeComplete('1234'), true);
eq('three is not', view.codeComplete('123'), false);
eq('four digits with a letter is not complete either', view.codeComplete('12a4'), false);
eq('the confirm button is off until four digits', view.confirmDisabled({ code: '123', busy: false }), true);
eq('and on at four', view.confirmDisabled({ code: '1234', busy: false }), false);
eq('and off while it is working', view.confirmDisabled({ code: '1234', busy: true }), true);

// ---- every answer the server can give, in words ----
eq('asking twice after verifying', view.startError(409), view.ALREADY_VERIFIED);
eq('too many codes', view.startError(429), view.TOO_MANY);
eq('the code could not be sent', view.startError(500), view.START_FAILED);
eq('a wrong code', view.confirmError(400), view.BAD_CODE);
eq('an expired code', view.confirmError(410), view.EXPIRED_CODE);
eq('already verified', view.confirmError(409), view.ALREADY_VERIFIED);
eq('too many tries', view.confirmError(429), view.TOO_MANY);
eq('a server that fell over', view.confirmError(500), view.CONFIRM_FAILED);
eq('every sentence is Arabic, none is a raw status', [view.BAD_CODE, view.EXPIRED_CODE, view.START_FAILED, view.CONFIRM_FAILED]
  .every((s) => /[\u0600-\u06FF]/.test(s) && !/error|failed/i.test(s)), true);

// ---- the life of the code, in the app's counted-noun form ----
eq('ten minutes', view.expiresText(600), 'الكود صالح 10 دقايق');
eq('two minutes', view.expiresText(120), 'الكود صالح دقيقتين');
eq('one minute', view.expiresText(60), 'الكود صالح دقيقة واحدة');
eq('nothing from the server still says something sane', view.expiresText(0), 'الكود صالح دقيقة واحدة');
eq('the phone is shown as it came', view.phoneShown('01027696267'), '01027696267');

// ---- the screen's guards, at the source ----
const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
const screen = src('app/verify-phone.tsx');
ok('the start call goes through the session guard', screen.includes('readPrivate(startPhoneVerify)'));
ok('the confirm call goes through the session guard', screen.includes('readPrivate(() => confirmPhoneVerify(cleanCode(code)))'));
ok('a second tap is refused', screen.includes('if (inFlight.current || !codeComplete(code)) return;') && screen.includes('if (inFlight.current) return;'));
ok('a superseded answer is dropped', screen.includes('isSuperseded(e)'));
ok('every face has its own block', ['verify-signed-out', 'verify-done', 'verify-start', 'verify-code-face'].every((t) => screen.includes(t)));
ok('the demo code is labelled as a demo', screen.includes('VERIFY_DEMO_TAG'));
ok('the account screen has the door', src('app/(tabs)/account.tsx').includes('testID="account-verify-link"'));

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-verify-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' };
delete env.SOUQ_DB;
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 200));

process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const B = `http://127.0.0.1:${PORT}`;
let up = false;
for (const end = Date.now() + 30000; Date.now() < end && !up;) {
  try { up = (await fetch(`${B}/api/meta`)).ok; } catch { /* booting */ }
  if (!up) await sleep(200);
}
ok('the server started', up);
if (!up) {
  console.log(`FAIL the server never answered on ${B} within 30s`);
  try { server.kill('SIGKILL'); } catch { /* gone */ }
  process.exit(1);
}

const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(B + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { s: r.status, j };
};

try {
  const api = await import(path.join(out, 'api.js'));
  const stamp = String(Date.now()).slice(-7);
  const signIn = async (phone, name) => {
    const started = await api.otpStart(phone);
    const done = await api.otpConfirm(phone, started.demo_code);
    api.setAuthToken(done.token, done.refresh_token || null);
    if (!done.user.name) await api.updateName(name);
    return done;
  };
  // An OTP sign-in already proves the number, so a verified account is the wrong starting point here: the PIN
  // sign-up is the account that still has a number to prove.
  const mkPin = async (phone, name) => {
    const otp = await call('/api/auth/otp/start', 'POST', { phone });
    const r = await call('/api/auth/register', 'POST', { name, phone, pin: '482913', code: otp.j.demo_code });
    api.setAuthToken(r.j.token, r.j.refresh_token || null);
    return r.j;
  };
  const me = await mkPin('0119' + stamp, 'محمود');
  ok('the account signed up with a PIN', !!me.token, JSON.stringify(me.j));
  ok('and starts unverified, which is what the code is for', me.user.verified === false, JSON.stringify(me.user.verified));

  const started = await api.startPhoneVerify();
  ok('asking for a code answers with a code in the demo build', !!started.demo_code, JSON.stringify(started));
  ok('and says how long it lives', started.expires_in_seconds === 600, String(started.expires_in_seconds));
  eq('the life reads in Arabic', view.expiresText(started.expires_in_seconds), 'الكود صالح 10 دقايق');

  const wrong = await settle(api.confirmPhoneVerify('0000'));
  ok('a wrong code is refused', !wrong.ok && wrong.error?.status === 400, JSON.stringify(wrong.error?.status));
  eq('and reads as "wrong code"', view.confirmError(wrong.error?.status || 0), view.BAD_CODE);

  const short = await settle(api.confirmPhoneVerify('12'));
  ok('a code that is not four digits is refused too', !short.ok && short.error?.status === 400, JSON.stringify(short.error?.status));

  const done = await api.confirmPhoneVerify(started.demo_code);
  ok('the right code verifies the number', done?.ok === true && done?.verified === true, JSON.stringify(done));

  const again = await settle(api.startPhoneVerify());
  ok('asking for another code after verifying is refused', !again.ok && again.error?.status === 409, JSON.stringify(again.error?.status));
  eq('and says the number is already verified', view.startError(again.error?.status || 0), view.ALREADY_VERIFIED);
  const againConfirm = await settle(api.confirmPhoneVerify(started.demo_code));
  ok('and confirming again is refused as well', !againConfirm.ok && againConfirm.error?.status === 409, JSON.stringify(againConfirm.error?.status));

  const fresh = await api.fetchMe();
  ok('the session now carries the verified badge', fresh.verified === true, JSON.stringify(fresh.verified));
  const profile = await api.fetchSellerProfile(fresh.id);
  ok('and so does the seller summary other people see', profile.summary?.verified === true, JSON.stringify(profile.summary?.verified));

  // the start limit: three codes per ten minutes, and the fourth is refused with a sentence, not a 500
  const two = await mkPin('0120' + stamp, 'سلمى');
  ok('a second unverified account', !!two.token && two.user.verified === false, JSON.stringify(two.user?.verified));
  const r1 = await settle(api.startPhoneVerify());
  const r2 = await settle(api.startPhoneVerify());
  const r3 = await settle(api.startPhoneVerify());
  const r4 = await settle(api.startPhoneVerify());
  ok('three codes go out', r1.ok && r2.ok && r3.ok, JSON.stringify([r1.ok, r2.ok, r3.ok]));
  ok('the fourth is rate limited', !r4.ok && r4.error?.status === 429, JSON.stringify(r4.error?.status));
  eq('and the screen has words for it', view.startError(r4.error?.status || 0), view.TOO_MANY);
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
