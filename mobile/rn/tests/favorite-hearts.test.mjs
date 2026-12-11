// The heart on a card, through the two things the app ships: src/favorite-mark.ts (when a heart exists, and what
// a tap is allowed to do) and components/FavoriteHeart.tsx (the control itself, used by both card shapes).
//
//   node tests/favorite-hearts.test.mjs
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

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-hearts-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'favorite-mark.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'favorite-mark.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const mark = await import(path.join(out, 'favorite-mark.js'));

// ---- when a card carries a heart ----
const vis = (o) => mark.heartVisible({ ready: true, hasUser: true, unverified: false, stale: false, ...o });
eq('a confirmed session gets the heart', vis({}), true);
eq('a signed-out reader keeps the heart - the tap asks for a sign-in', vis({ hasUser: false }), true);
eq('nothing is drawn before the session is restored', vis({ ready: false, hasUser: false }), false);
eq('an unverified session gets no heart', vis({ unverified: true }), false);
eq('and a session that went stale mid-use gets no heart either', vis({ stale: true }), false);
eq('stale wins even while a user is in memory', vis({ stale: true, hasUser: true }), false);

// ---- what a tap may change ----
eq('the server saving the ad fills the heart', mark.afterToggle(false, { favorite: true }), true);
eq('the server un-saving it empties the heart', mark.afterToggle(true, { favorite: false }), false);
// the one that matters: a local flip would fill a heart the server left empty
eq('an answer that says "not saved" does not fill an empty heart', mark.afterToggle(false, { favorite: false }), false);
eq('an answer that says "saved" does not empty a filled heart', mark.afterToggle(true, { favorite: true }), true);
eq('a body with no favorite field changes nothing', mark.afterToggle(true, {}), true);
eq('a null body changes nothing', mark.afterToggle(false, null), false);
eq('an undefined body changes nothing', mark.afterToggle(true, undefined), true);
eq('a string "true" is not a boolean and changes nothing', mark.afterToggle(false, { favorite: 'true' }), false);
eq('a 1 is not a boolean and changes nothing', mark.afterToggle(false, { favorite: 1 }), false);

// ---- one tap at a time ----
eq('a free heart accepts a tap', mark.canToggle(false), true);
eq('a heart with a toggle in the air refuses the second tap', mark.canToggle(true), false);

// ---- what the heart looks like and says ----
eq('saved draws the filled heart', mark.heartIcon(true), 'heart');
eq('unsaved draws the outline', mark.heartIcon(false), 'heart-outline');
eq('saving is confirmed in words', mark.toggleSaid(true), mark.FAVORITE_SAVED);
eq('un-saving is confirmed in words', mark.toggleSaid(false), mark.FAVORITE_REMOVED);
ok('the failure line says it could not be changed', mark.FAVORITE_FAILED.includes('مش قادرين'), mark.FAVORITE_FAILED);
ok('the signed-out line is the site\'s own sentence', mark.FAVORITE_NEEDS_LOGIN.includes('سجل دخول'), mark.FAVORITE_NEEDS_LOGIN);

// ---- the component is wired the way the module expects ----
const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
const heart = src('components/FavoriteHeart.tsx');
ok('the card heart decides visibility through the module', heart.includes('heartVisible({ ready, hasUser: !!user, unverified, stale })'));
ok('a signed-out tap goes to the sign-in screen', heart.includes("router.push('/login')"));
ok('the toggle goes through the session guard', heart.includes('readPrivate(() => toggleFavorite(listingId))'));
ok('a superseded answer is dropped instead of painted', heart.includes('isSuperseded(e)'));
ok('the heart moves only to the answer the module accepted', heart.includes('const next = afterToggle(saved, r);'));
ok('there is no local flip of the heart', !heart.includes('setSaved(!saved)') && !heart.includes('setSaved((s) => !s)'));
ok('a second tap in the same frame is refused', heart.includes('canToggle(inFlight.current)'));
ok('the heart is disabled while it works', heart.includes('disabled={busy}'));
ok('a screen reader hears it is a toggle', heart.includes('aria-pressed={saved}'));
ok('the list\'s own answer re-seeds it', heart.includes('if (!inFlight.current) setSaved(!!isFavorite);'));
const card = src('components/ListingCard.tsx');
eq('the grid card carries the heart', (card.match(/<FavoriteHeart /g) || []).length, 2);
ok('and passes the answer the list already had', card.includes('isFavorite={listing.is_favorite}'));
const browseSrc = src('app/(tabs)/browse.tsx');
ok('browse renders that card', browseSrc.includes('<ListingCard listing={item}'));
const homeSrc = src('app/(tabs)/index.tsx');
ok('home renders both shapes', homeSrc.includes('<FeaturedCard') && homeSrc.includes('<ListingCard'));

// ---- a real server: the list answer the hearts start from ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-hearts-data-'));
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
  const seller = await signIn('0113' + stamp, 'بائع');
  const buyer = await signIn('0114' + stamp, 'مشتري');
  const other = await signIn('0115' + stamp, 'مشتري تاني');
  ok('three accounts signed in through the app\'s own OTP calls', !!seller.token && !!buyer.token && !!other.token);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة.', price, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, seller.token)).j?.id;
  const A = await publish('لاب توب للبيع', 8000);
  const Cc = await publish('موبايل قديم', 1200);
  ok('the seller published two ads', !!(A && Cc), JSON.stringify([A, Cc]));

  // the card's starting state comes from the list itself, not from a second read per card
  const cardOf = async (id) => (await api.fetchListings({ q: '' })).listings.find((l) => l.id === id);
  api.setAuthToken(buyer.token);
  const before = await cardOf(A);
  ok('the browse list carries the heart\'s starting answer', before && before.is_favorite === false, JSON.stringify(before?.is_favorite));

  const saved = await api.toggleFavorite(A);
  eq('a tap saves it', saved.favorite, true);
  const afterSave = await cardOf(A);
  ok('and the next list says it is saved', afterSave.is_favorite === true, JSON.stringify(afterSave?.is_favorite));

  api.setAuthToken(other.token);
  const strangers = await cardOf(A);
  ok('another account\'s list does not carry that mark', strangers.is_favorite === false, JSON.stringify(strangers?.is_favorite));

  api.setAuthToken(null);
  const anon = await cardOf(A);
  ok('a signed-out list carries no mark at all', anon.is_favorite === false, JSON.stringify(anon?.is_favorite));
  const anonTap = await call(`/api/listings/${A}/favorite`, 'POST');
  ok('and a signed-out tap is refused, which is why the heart asks for a sign-in', anonTap.s === 401, String(anonTap.s));

  api.setAuthToken(buyer.token);
  const unsaved = await api.toggleFavorite(A);
  eq('the second tap un-saves it', unsaved.favorite, false);
  const afterUnsave = await cardOf(A);
  ok('and the list follows the server down to false', afterUnsave.is_favorite === false, JSON.stringify(afterUnsave?.is_favorite));
  ok('the heart on a card and the ad page cannot disagree', (await api.fetchListing(A)).is_favorite === false);
  const listed = await cardOf(Cc);
  ok('an ad nobody touched stays unsaved', listed.is_favorite === false, JSON.stringify(listed?.is_favorite));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
