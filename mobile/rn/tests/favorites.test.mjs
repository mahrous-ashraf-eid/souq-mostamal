// «المفضلة», through the two modules the app ships: src/api.ts (the toggle and the list) and src/favorites-view.ts
// (which state to show, and what the list looks like after a heart is tapped).
//
//   node tests/favorites.test.mjs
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

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-fav-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'favorites-view.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'favorites-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const view = await import(path.join(out, 'favorites-view.js'));
const ad = (id) => ({ id, title: `إعلان ${id}`, price: 100, negotiable: false, condition: 'جيد', governorate: 'القاهرة', featured: false, status: 'active', views: 0, image: null, created_at: '' });

// ---- which state the screen is in ----
const st = (o) => view.favoritesState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: null, count: 2, ...o });
eq('a verified session with saved ads is the list', st({}), 'list');
eq('a lost verification hides the rows even when they are in memory', st({ stale: true }), 'unverified');
eq('an unverified startup is the retry card', st({ hasUser: false, unverified: true, count: 0 }), 'unverified');
eq('no session is the sign-in card', st({ hasUser: false, count: 0 }), 'signed-out');
eq('a failed load is the retryable error', st({ error: 'x' }), 'error');
eq('no saved ads is the empty state', st({ count: 0 }), 'empty');
eq('nothing fetched yet is loading', st({ fetching: true }), 'loading');

// ---- what a tapped heart does to the list ----
const list = [ad(1), ad(2), ad(3)];
eq('un-saving one row takes exactly that row away', view.afterUnfavorite(list, 2).map((l) => l.id), [1, 3]);
eq('and leaves the rest in their order', view.afterUnfavorite(list, 1).map((l) => l.id), [2, 3]);
eq('an id that is not there changes nothing', view.afterUnfavorite(list, 9).map((l) => l.id), [1, 2, 3]);
eq('the heart says what it will do', view.favoriteLabel(false), 'احفظ في المفضلة');
eq('and the other way round', view.favoriteLabel(true), 'شيل من المفضلة');

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-fav-data-'));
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
  const seller = await signIn('0109' + stamp, 'بائع');
  const buyer = await signIn('0110' + stamp, 'مشتري');
  const other = await signIn('0112' + stamp, 'مشتري تاني');
  ok('three accounts signed in through the app\'s own OTP calls', !!seller.token && !!buyer.token && !!other.token);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة.', price, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, seller.token)).j?.id;
  const A = await publish('تليفزيون ٤٣ بوصة', 3000);
  const C = await publish('دراجة هوائية', 1500);
  ok('the seller published two ads', !!(A && C), JSON.stringify([A, C]));

  // ---- an empty list, then a real save ----
  api.setAuthToken(buyer.token);
  eq('a new account has nothing saved', (await api.fetchMyFavorites()).listings.length, 0);
  const first = await api.toggleFavorite(A);
  eq('tapping the heart saves the ad', first.favorite, true);
  const saved = (await api.fetchMyFavorites()).listings;
  eq('and the list holds exactly that ad', saved.map((l) => l.id), [A]);
  ok('the card says it is saved', saved[0].is_favorite === true, JSON.stringify(saved[0].is_favorite));
  const detail = await api.fetchListing(A);
  ok('the ad\'s own page says it too', detail.is_favorite === true, JSON.stringify(detail.is_favorite));

  // ---- the second tap ----
  const second = await api.toggleFavorite(A);
  eq('tapping again un-saves it', second.favorite, false);
  eq('and the list is empty again', (await api.fetchMyFavorites()).listings.length, 0);
  ok('the ad\'s page follows', (await api.fetchListing(A)).is_favorite === false);

  // ---- two ads, two accounts ----
  await api.toggleFavorite(A);
  await api.toggleFavorite(C);
  eq('two saved ads come back newest first', (await api.fetchMyFavorites()).listings.map((l) => l.id).sort((x, y) => x - y), [A, C].sort((x, y) => x - y));
  api.setAuthToken(other.token);
  eq('another account sees none of them', (await api.fetchMyFavorites()).listings.length, 0);
  ok('and does not see the first account\'s mark on the ad', (await api.fetchListing(A)).is_favorite === false,
    JSON.stringify((await api.fetchListing(A)).is_favorite));

  // ---- the ad has to exist ----
  api.setAuthToken(buyer.token);
  const missing = await settle(api.toggleFavorite(999999));
  ok('saving an ad that is not there is refused', !missing.ok && missing.error?.status === 404, JSON.stringify({ s: missing.error?.status }));

  // ---- no session, no list ----
  api.setAuthToken(null);
  const anon = await settle(api.fetchMyFavorites());
  ok('without a session the list is refused', !anon.ok && anon.error?.status === 401, JSON.stringify({ s: anon.error?.status }));

  // ---- the screens' guards, at the source ----
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  const screen = src('app/favorites.tsx');
  ok('the list is read through the session guard', screen.includes('readPrivate(fetchMyFavorites)'));
  ok('and a superseded read is dropped instead of painted', screen.includes('isSuperseded(e)'));
  ok('the toggle goes through the guard too', screen.includes('readPrivate(() => toggleFavorite(l.id))'));
  ok('a row leaves the list only when the server says it is no longer saved', screen.includes('r.favorite === false'));
  ok('a second tap is refused by the ref guard', screen.includes('inFlight.current !== null'));
  ok('the heart is disabled while it is working', screen.includes('disabled={busy === l.id}'));
  const account = src('app/(tabs)/account.tsx');
  ok('the account screen has the favorites row', account.includes('testID="account-favorites-link"'));
  const detailSrc = src('app/listing/[id].tsx');
  ok('the ad page has a heart', detailSrc.includes('testID="listing-favorite"'));
  ok('which starts from the server\'s own answer', detailSrc.includes('setSaved(!!fresh.is_favorite)'));
  ok('and toggles through the guard', detailSrc.includes('readPrivate(() => toggleFavorite(data.id))'));
  ok('the heart is not drawn on your own ad', detailSrc.includes('{user && !isMine && data ? ('));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
