// What the app does when it opens and the server will not confirm the stored session.
//
// The decision itself lives in src/session.ts (plain TypeScript, no renderer), and the calls it makes are
// the app's own src/api.ts. This drives both against a real server on synthetic data, through a proxy that
// can fail the way a phone's network fails: a 503, a destroyed socket, a dead refresh endpoint.
//
//   node tests/session.test.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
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

// ---- the app's own modules ----
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-session-'));
const tsc = spawnSync('npx', ['tsc',
  path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'session.ts'), path.join(APP_DIR, 'src', 'offers-view.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
for (const f of ['api.js', 'session.js', 'offers-view.js']) {
  if (!fs.existsSync(path.join(out, f))) {
    console.log(`FAIL ${f} did not compile`);
    console.log(tsc.stdout || '', tsc.stderr || '');
    process.exit(1);
  }
}

// ---- a real server, and a proxy in front of it that can fail ----
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.unref(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const API_PORT = await freePort();
const PROXY_PORT = await freePort();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-session-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(API_PORT), SOUQ_DEMO_CODES: '1', SOUQ_TEST_HARNESS: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' };
delete env.SOUQ_DB;
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 200));
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const A = `http://127.0.0.1:${API_PORT}`;
let up = false;
for (const end = Date.now() + 30000; Date.now() < end && !up;) {
  try { up = (await fetch(`${A}/api/meta`)).ok; } catch { /* booting */ }
  if (!up) await sleep(200);
}
ok('the server started', up);
if (!up) { try { server.kill('SIGKILL'); } catch { /* gone */ } process.exit(1); }

// The network between the app and the server, with the two failure shapes a phone actually has:
// a server that answers 503, and a connection that never lands.
const mode = { me: 'pass', refresh: 'pass', all: 'pass', meDelay: 0, refreshDelay: 0, refuseData: false };
const seen = [];
const proxy = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null });
  if (mode.all === 'refuse') { req.socket.destroy(); return; }
  if (mode.refuseData && req.url === '/api/my/offers') { req.socket.destroy(); return; }
  if (req.url === '/api/me' && mode.meDelay) await sleep(mode.meDelay);
  if (req.url === '/api/auth/refresh' && mode.refreshDelay) await sleep(mode.refreshDelay);
  if (mode.me === '503' && req.url === '/api/me') { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"unavailable"}'); return; }
  if (mode.refresh === '503' && req.url === '/api/auth/refresh') { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":"unavailable"}'); return; }
  if (mode.refresh === 'refuse' && req.url === '/api/auth/refresh') { req.socket.destroy(); return; }
  try {
    const r = await fetch(A + req.url, { method: req.method, headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` }, body });
    const buf = Buffer.from(await r.arrayBuffer());
    const h = {};
    r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(k)) h[k] = v; });
    res.writeHead(r.status, h);
    res.end(buf);
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e) }));
  }
});
await new Promise((r) => proxy.listen(PROXY_PORT, '127.0.0.1', r));
const B = `http://127.0.0.1:${PROXY_PORT}`;
process.env.EXPO_PUBLIC_API_BASE = B;

const api = await import(path.join(out, 'api.js'));
const session = await import(path.join(out, 'session.js'));
const view = await import(path.join(out, 'offers-view.js'));

// A stand-in for the keychain (expo-secure-store) / localStorage: the same three keys, in memory.
const mkKV = (initial = {}) => {
  const m = new Map(Object.entries(initial));
  return {
    async get() { return m.has('v') ? m.get('v') : null; },
    async set(v) { m.set('v', v); },
    async clear() { m.delete('v'); },
    peek() { return m.has('v') ? m.get('v') : null; },
  };
};
const mkStore = ({ token = null, refresh = null, phone = null } = {}) => ({
  token: mkKV(token === null ? {} : { v: token }),
  refresh: mkKV(refresh === null ? {} : { v: refresh }),
  phone: mkKV(phone === null ? {} : { v: phone }),
});
// AuthProvider installs this once (auth.tsx) on its one stable store; the same function here, on one store.
const rotStore = mkStore();
api.onTokens(session.persistRotatedTokens(rotStore, api.getRefreshToken));
let unverifiedSignals = 0;
api.onSessionUnverified(() => { unverifiedSignals += 1; });

const deps = (store) => ({
  store,
  setTokens: (t, r) => api.setAuthToken(t, r),
  fetchMe: () => api.fetchMe(),
});
const snapshot = (store) => ({ token: store.token.peek(), refresh: store.refresh.peek(), phone: store.phone.peek() });

try {
  // ---- the rules, on their own ----
  eq('a 401 is a rejection', session.classifyBootFailure({ status: 401 }), 'rejected');
  eq('a 403 is a rejection', session.classifyBootFailure({ status: 403 }), 'rejected');
  eq('a 503 is not', session.classifyBootFailure({ status: 503 }), 'unverified');
  eq('a 429 is not', session.classifyBootFailure({ status: 429 }), 'unverified');
  eq('the "unknown" error the api raises for a dead refresh is not a rejection', session.classifyBootFailure({ status: 0 }), 'unverified');
  eq('a thrown network error is not a rejection', session.classifyBootFailure(new TypeError('Failed to fetch')), 'unverified');
  eq('and neither is nothing at all', session.classifyBootFailure(undefined), 'unverified');

  // the offers screen can never be the list while the session is unverified, whatever else is true
  eq('an unverified session is the retry state',
    view.offersScreenState({ ready: true, fetching: false, hasUser: false, unverified: true, error: null, count: 0 }), 'unverified');
  eq('even with rows already in memory, an unverified session is not the list',
    view.offersScreenState({ ready: true, fetching: false, hasUser: false, unverified: true, error: null, count: 3 }), 'unverified');
  eq('a signed-out session is the sign-in card',
    view.offersScreenState({ ready: true, fetching: false, hasUser: false, unverified: false, error: null, count: 0 }), 'signed-out');
  eq('a confirmed session with rows is the list',
    view.offersScreenState({ ready: true, fetching: false, hasUser: true, unverified: false, error: null, count: 3 }), 'list');

  // ---- a real session to break ----
  const phone = '0157' + String(Date.now()).slice(-7);
  const start = await (await fetch(`${A}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) })).json();
  const pair = await (await fetch(`${A}/api/auth/otp/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, code: start.demo_code }) })).json();
  ok('signed in with the app\'s own OTP flow', !!pair.token && !!pair.refresh_token);
  const userId = pair.user.id;

  // A second account, signed in before the race cases: they need two sessions to switch between.
  const phone2 = '0158' + String(Date.now()).slice(-7);
  const start2 = await (await fetch(`${A}/api/auth/otp/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: phone2 }) })).json();
  const pair2 = await (await fetch(`${A}/api/auth/otp/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: phone2, code: start2.demo_code }) })).json();
  ok('a second account signed in for the switch cases', !!pair2.token && !!pair2.refresh_token && pair2.user.id !== userId);
  const otpCalls = () => seen.filter((r) => /\/api\/auth\/otp\//.test(r.url)).length;
  const otpBefore = otpCalls();

  // ---- 1. nothing stored: signed out, and no request wasted ----
  const empty = mkStore();
  const seenBefore = seen.length;
  const r1 = await session.restoreSession(deps(empty));
  eq('with nothing stored the app is signed out', r1.kind, 'signed-out');
  eq('and it does not call the server to find that out', seen.length - seenBefore, 0);

  // ---- 2. a good stored pair: authenticated, and the store is left alone ----
  const good = mkStore({ token: pair.token, refresh: pair.refresh_token, phone });
  const r2 = await session.restoreSession(deps(good));
  eq('a stored session is confirmed with the server', r2.kind, 'authenticated');
  eq('and it is the right person', r2.user?.id, userId);
  eq('the stored phone comes back with it', r2.phone, phone);
  eq('the credentials are still in the store', snapshot(good), { token: pair.token, refresh: pair.refresh_token, phone });

  // ---- 3. the server answers 503: unverified, nothing thrown away ----
  mode.me = '503';
  const r3 = await session.restoreSession(deps(good));
  eq('a 503 at startup is not a sign-out', r3.kind, 'unverified');
  eq('the access token survives it', good.token.peek(), pair.token);
  eq('the refresh token survives it', good.refresh.peek(), pair.refresh_token);
  eq('and the phone survives it', good.phone.peek(), phone);
  ok('no user is handed out from an unconfirmed session', !('user' in r3), JSON.stringify(r3));
  // the very result the boot just returned is what the offers screen decides from: no user, so no list,
  // so no row and no accept/decline/withdraw/confirm anywhere on it.
  eq('the offers screen shows the retry card for exactly that outcome',
    view.offersScreenState({ ready: true, fetching: false, hasUser: !!r3.user, unverified: r3.kind === 'unverified', error: null, count: 0 }),
    'unverified');

  // ---- 4. it recovers, with no new code ----
  mode.me = 'pass';
  const r4 = await session.restoreSession(deps(good));
  eq('the retry restores the same session', r4.kind, 'authenticated');
  eq('for the same person', r4.user?.id, userId);
  eq('and no code was asked for again', otpCalls(), otpBefore);

  // ---- 5. the connection never lands at all ----
  mode.all = 'refuse';
  const r5 = await session.restoreSession(deps(good));
  mode.all = 'pass';
  eq('a dead connection is not a sign-out either', r5.kind, 'unverified');
  eq('and the credentials are untouched', snapshot(good), { token: pair.token, refresh: pair.refresh_token, phone });

  // ---- 6. the access token is dead, the refresh endpoint is down ----
  // The one case that used to end the session: a 401 on the call, a 503 on the exchange.
  await rotStore.token.set('dead-access-token');
  await rotStore.refresh.set(pair.refresh_token);
  await rotStore.phone.set(phone);
  const expired = rotStore;
  mode.refresh = '503';
  const r6 = await session.restoreSession(deps(expired));
  eq('an expired access token plus an unreachable refresh is unverified', r6.kind, 'unverified');
  eq('the dead access token is kept (the refresh token can still replace it)', expired.token.peek(), 'dead-access-token');
  eq('the refresh token is kept', expired.refresh.peek(), pair.refresh_token);

  // ---- 7. and it heals through the refresh flow once the server is back ----
  mode.refresh = 'pass';
  const r7 = await session.restoreSession(deps(expired));
  eq('the refresh flow heals it', r7.kind, 'authenticated');
  eq('for the same person', r7.user?.id, userId);
  ok('the app\'s own rotation handler writes the new pair to the store, not only to memory',
    expired.token.peek() !== 'dead-access-token' && expired.refresh.peek() !== pair.refresh_token,
    JSON.stringify({ token: expired.token.peek()?.slice(0, 6), refresh: expired.refresh.peek()?.slice(0, 6) }));
  eq('still with no new code', otpCalls(), otpBefore);

  // ---- 8. the server really rejects the session: credentials go ----
  const bad = mkStore({ token: 'not-a-token', refresh: 'not-a-refresh-token', phone });
  const r8 = await session.restoreSession(deps(bad));
  eq('a rejected session is signed out', r8.kind, 'signed-out');
  eq('and every stored credential is gone', snapshot(bad), { token: null, refresh: null, phone: null });
  eq('the in-memory tokens are gone too', [api.getRefreshToken(), await (async () => { try { await api.fetchMe(); return 'call-went-through'; } catch (e) { return e.status; } })()], [null, 401]);

  // The rotation handler's own contract: it writes a pair only while that pair is still the session.
  {
    const guard = mkStore({ token: 'old-token', refresh: 'old-refresh', phone: 'p' });
    session.persistRotatedTokens(guard, () => 'a-different-session')({ token: 'new-token', refresh_token: 'new-refresh' });
    await sleep(20); // the keychain write is asynchronous; give a wrong write the same chance to land
    eq('a rotation that no longer matches the session writes nothing', snapshot(guard), { token: 'old-token', refresh: 'old-refresh', phone: 'p' });
    session.persistRotatedTokens(guard, () => 'new-refresh')({ token: 'new-token', refresh_token: 'new-refresh' });
    await sleep(20);
    eq('and the one that matches is written', snapshot(guard), { token: 'new-token', refresh: 'new-refresh', phone: 'p' });
  }

  // ---- 8b. a check or an exchange that lands late may not write anything ----
  // This is the invariant the UI guard alone cannot give: stale work must not persist credentials, clear them,
  // or replace the account the app is on.
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

  // (a) a startup check in flight when the person signs out
  {
    const store = mkStore({ token: pair.token, refresh: pair.refresh_token, phone });
    mode.meDelay = 700;
    const boot = session.restoreSession(deps(store));
    await sleepMs(150);
    await session.forgetSession(store);          // what the sign-out button does
    api.setAuthToken(null, null);
    const r = await boot;
    mode.meDelay = 0;
    eq('a startup check that lands after sign-out is discarded', r.kind, 'superseded');
    eq('and it wrote nothing back into the store', snapshot(store), { token: null, refresh: null, phone: null });
    eq('the in-memory session is still gone', api.getRefreshToken(), null);
    eq('and reopening the app is signed out', (await session.restoreSession(deps(store))).kind, 'signed-out');
  }

  // (b) a startup check in flight when another account signs in
  {
    const store = mkStore({ token: pair.token, refresh: pair.refresh_token, phone });
    mode.meDelay = 700;
    const boot = session.restoreSession(deps(store));
    await sleepMs(150);
    session.beginSessionChange();                 // what adopt() does on a sign-in
    api.setAuthToken(pair2.token, pair2.refresh_token);
    await store.token.set(pair2.token);
    await store.refresh.set(pair2.refresh_token);
    const r = await boot;
    mode.meDelay = 0;
    eq('a startup check that lands after a switch is discarded', r.kind, 'superseded');
    eq('the other account is still the one in memory', api.getRefreshToken(), pair2.refresh_token);
    eq('and still the one in the store', snapshot(store).refresh, pair2.refresh_token);
  }

  // (c) a token exchange in flight when the person signs out
  {
    const store = rotStore;
    await store.token.set('dead-access-token');
    await store.refresh.set(pair2.refresh_token);
    await store.phone.set(phone);
    api.setAuthToken('dead-access-token', pair2.refresh_token);
    mode.refreshDelay = 700;
    const call = settle(api.fetchMe());
    await sleepMs(150);
    await session.forgetSession(store);
    api.setAuthToken(null, null);
    const r = await call;
    mode.refreshDelay = 0;
    ok('an exchange that lands after sign-out does not answer as a session', !r.ok, JSON.stringify(r.ok));
    eq('it answers "superseded"', r.error?.code, 'superseded');
    eq('the rotated pair was NOT written into the store', snapshot(store), { token: null, refresh: null, phone: null });
    eq('and no tokens were put back in memory', api.getRefreshToken(), null);
  }

  // (d) an exchange in flight when another account signs in
  {
    const store = rotStore;
    await store.token.set('dead-access-token');
    await store.refresh.set('a-refresh-token-of-the-first-account');
    await store.phone.set(phone);
    api.setAuthToken('dead-access-token', 'a-refresh-token-of-the-first-account');
    mode.refreshDelay = 700;
    const call = settle(api.fetchMe());
    await sleepMs(150);
    session.beginSessionChange();
    api.setAuthToken(pair2.token, pair2.refresh_token);
    await store.token.set(pair2.token);
    await store.refresh.set(pair2.refresh_token);
    const r = await call;
    mode.refreshDelay = 0;
    eq('the exchange that lands after the switch is superseded', r.error?.code, 'superseded');
    eq('the switched-to account keeps its tokens in memory', api.getRefreshToken(), pair2.refresh_token);
    eq('and its pair is the one in the store', snapshot(store), { token: pair2.token, refresh: pair2.refresh_token, phone });
  }

  // ---- 8c. losing verification mid-use is its own event, and it is not an ordinary network error ----
  {
    unverifiedSignals = 0;
    api.setAuthToken('dead-access-token', pair2.refresh_token);
    mode.refresh = '503';
    const r = await settle(api.fetchMe());
    mode.refresh = 'pass';
    ok('a refused call whose renewal cannot be verified fails as "unreachable"', !r.ok && r.error?.code === 'unreachable',
      JSON.stringify({ status: r.error?.status, code: r.error?.code }));
    eq('and the app is told exactly once that verification was lost', unverifiedSignals, 1);
    eq('the credentials were not erased', api.getRefreshToken(), pair2.refresh_token);

    // the same call, refused by a network that never reaches the server, is not a lost verification
    unverifiedSignals = 0;
    api.setAuthToken(pair2.token, pair2.refresh_token);
    mode.refuseData = true;
    const dropped = await settle(api.fetchMyOffers());
    mode.refuseData = false;
    ok('a dropped connection is a different failure', !dropped.ok && dropped.error?.status === undefined,
      JSON.stringify({ status: dropped.error?.status, name: dropped.error?.name }));
    eq('and it does not claim the verification was lost', unverifiedSignals, 0);
  }

  // a lost verification hides the private screen, and a confirmed one brings it back
  eq('a stale session is not the offers list',
    view.offersScreenState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: true, error: null, count: 4 }), 'unverified');
  eq('a confirmed session with rows is the list again',
    view.offersScreenState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: null, count: 4 }), 'list');
  eq('and a network error on a confirmed session keeps the rows',
    view.offersScreenState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: 'x', count: 4 }), 'error');

  // ---- 8d. a keychain write that is already running cannot outlive the session it belongs to ----
  // A device keychain write is asynchronous, and nothing cancels it once it starts. These cases hold the write
  // open, change the session underneath it, and only then let it land - the shape of a slow phone, not a fast
  // test machine.
  const mkSlowStore = (initial = {}) => {
    const gate = {};
    gate.p = new Promise((r) => { gate.release = r; });
    let armed = true;
    const slowKV = (v = null) => {
      const m = new Map(v === null ? [] : [['v', v]]);
      return {
        async get() { return m.has('v') ? m.get('v') : null; },
        async set(v) { if (armed) { armed = false; await gate.p; } m.set('v', v); },
        async clear() { m.delete('v'); },
        peek() { return m.has('v') ? m.get('v') : null; },
      };
    };
    return {
      store: { token: slowKV(initial.token ?? null), refresh: slowKV(initial.refresh ?? null), phone: slowKV(initial.phone ?? null) },
      release: () => gate.release(),
    };
  };

  {
    // a rotation that arrives after the sign-out, before any write started: nothing is written at all
    const quiet = mkStore();
    const persist = session.persistRotatedTokens(quiet, api.getRefreshToken, api.getAuthToken);
    api.setAuthToken(null, null);
    persist({ token: 'late-access', refresh_token: 'late-refresh' });
    await sleep(20);
    eq('a rotation that arrives after sign-out writes nothing', snapshot(quiet), { token: null, refresh: null, phone: null });
  }

  {
    // sign-out while the rotated pair is still being written
    const { store: slow, release } = mkSlowStore();
    const persist = session.persistRotatedTokens(slow, api.getRefreshToken, api.getAuthToken);
    api.setAuthToken('access-a', 'refresh-a-rotated');
    persist({ token: 'access-a-rotated', refresh_token: 'refresh-a-rotated' }); // the write starts and blocks
    await sleep(10);
    api.setAuthToken(null, null);
    await session.forgetSession(slow);
    release();
    await sleep(40);
    eq('a keychain write already running cannot put a signed-out session back', snapshot(slow), { token: null, refresh: null, phone: null });
  }

  {
    // another account signs in while the previous account's rotated pair is still being written
    const { store: slow, release } = mkSlowStore();
    const persist = session.persistRotatedTokens(slow, api.getRefreshToken, api.getAuthToken);
    api.setAuthToken('access-b', 'refresh-b-rotated');
    persist({ token: 'access-b-rotated', refresh_token: 'refresh-b-rotated' });
    await sleep(10);
    api.setAuthToken('access-c', 'refresh-c'); // the new account
    release();
    await sleep(40);
    eq("a late write from the previous account leaves the new account's pair in the store", snapshot(slow), { token: 'access-c', refresh: 'refresh-c', phone: null });
  }

  {
    // a startup check still running when a sign-in adopts the device: the generation moves first, so the check
    // is already stale while the keychain write below is still blocked
    const { store: slow, release } = mkSlowStore({ token: 'stored-old-token', refresh: 'stored-old-refresh' });
    const genBefore = session.sessionGeneration();
    const boot = session.restoreSession({
      store: slow,
      setTokens: (t, r) => api.setAuthToken(t, r),
      fetchMe: async () => { await sleep(30); return { id: userId }; },
    });
    await sleep(5);
    const adopting = session.adoptSession(slow, { token: 'access-new', refresh: 'refresh-new', phone });
    eq('adopting a session moves the generation immediately, before its writes', session.sessionGeneration(), genBefore + 1);
    const bootRes = await boot; // lands while the adoption is still writing
    eq('the startup check that was running is discarded instead of applied over the new account', bootRes.kind, 'superseded');
    release();
    await adopting;
    eq('and the adopted pair is what the store holds', snapshot(slow), { token: 'access-new', refresh: 'refresh-new', phone });
  }

  {
    // an old account's private read that lands after the switch
    api.setAuthToken('access-old', 'refresh-old');
    const slowRead = api.readPrivate(async () => { await sleep(40); return { offers: [{ id: 1 }] }; });
    await sleep(5);
    api.setAuthToken('access-new', 'refresh-new');
    const r = await settle(slowRead);
    ok('a private read that lands after the account changed is dropped, not painted', !r.ok && api.isSuperseded(r.error),
      JSON.stringify(r.ok ? 'resolved' : { status: r.error?.status, code: r.error?.code }));
    // and the same read on an unchanged session still delivers its rows
    api.setAuthToken('access-same', 'refresh-same');
    const same = await settle(api.readPrivate(async () => ({ offers: [{ id: 2 }] })));
    eq('a private read on an unchanged session delivers its rows', same.ok ? same.value : null, { offers: [{ id: 2 }] });
  }

  // a guard a screen forgets to use protects nothing, so the three private screens are checked at the source
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  ok('the offers read goes through the session guard', src('app/offers.tsx').includes('readPrivate(fetchMyOffers)'));
  ok('the messages read goes through the session guard', src('app/(tabs)/messages.tsx').includes('readPrivate(fetchConversations)'));
  ok('the chat read goes through the session guard', src('app/chat/[id].tsx').includes('readPrivate(() => fetchConversation'));
  ok('no private read bypasses the guard',
    !/await fetchMyOffers\(\)|await fetchConversations\(\)|await fetchConversation\(/.test(
      ['app/offers.tsx', 'app/(tabs)/messages.tsx', 'app/chat/[id].tsx'].map(src).join('\n')));

  // ---- 9. explicit sign-out: server-side revocation, and the device forgets ----
  // pair2 was signed in before the race cases and never rotated, so it is a live pair to sign out with.
  const fresh = mkStore({ token: pair2.token, refresh: pair2.refresh_token, phone: phone2 });
  api.setAuthToken(pair2.token, pair2.refresh_token);
  const out1 = await api.signOut();
  ok('sign-out is accepted by the server', out1?.ok === true, JSON.stringify(out1));
  const reuse = await fetch(`${A}/api/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: pair2.refresh_token }) });
  eq('the signed-out refresh token cannot mint a new session', reuse.status, 401);
  await session.forgetSession(fresh);
  api.setAuthToken(null, null);
  eq('the device forgot everything', snapshot(fresh), { token: null, refresh: null, phone: null });
  const afterOut = await session.restoreSession(deps(fresh));
  eq('and reopening the app is signed out, not retrying', afterOut.kind, 'signed-out');

  // ---- 10. after sign-out nothing leaves the phone carrying a token ----
  const before = seen.length;
  try { await api.fetchMe(); } catch { /* 401 expected */ }
  const last = seen.slice(before).find((r) => r.url === '/api/me');
  ok('the request after sign-out carries no Authorization header', !!last && last.auth === null, JSON.stringify(last));
} finally {
  try { proxy.close(); } catch { /* gone */ }
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
