// «إعلاناتي», driven through the two modules the app ships: src/api.ts (the calls) and src/my-listings-view.ts
// (which moves a row has, how the list is split, and what the server's answer means). No renderer, no framework:
// this process compiles the TypeScript, boots the real server on synthetic data, signs in with the app's own OTP
// calls, and runs every one of the six operations against it.
//
//   node tests/my-listings.test.mjs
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
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const settle = async (p) => { try { return { ok: true, value: await p }; } catch (e) { return { ok: false, error: e }; } };

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

// ---- the app's own source, compiled the way the app compiles it ----
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-mylistings-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'my-listings-view.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'my-listings-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const view = await import(path.join(out, 'my-listings-view.js'));
const keys = (l) => view.listingActions(l).map((a) => a.key);

// ---- the rules, on rows the screen can meet ----
const row = (o) => ({
  id: 1, title: 'إعلان', price: 1000, negotiable: false, condition: 'جيد', governorate: 'القاهرة',
  featured: false, status: 'active', views: 3, image: null, created_at: '', sale_cycle: 2, ...o,
});

eq('an active ad gets edit, sold, feature, duplicate and delete', keys(row({})), ['edit', 'sold', 'feature', 'duplicate', 'delete']);
eq('an already featured active ad loses the feature move', keys(row({ featured: true })), ['edit', 'sold', 'duplicate', 'delete']);
eq('a sold ad gets repost instead of sold', keys(row({ status: 'sold' })), ['edit', 'repost', 'duplicate', 'delete']);
eq('a hidden ad gets neither sold nor repost', keys(row({ status: 'hidden' })), ['edit', 'duplicate', 'delete']);
eq('a rejected ad is the same', keys(row({ status: 'rejected' })), ['edit', 'duplicate', 'delete']);
eq('the site\'s own word for a sold ad', view.listingStatusLabel('sold'), 'اتباع');
eq('and for an active one', view.listingStatusLabel('active'), 'نشط');
eq('an unknown status is shown as it is instead of being hidden', view.listingStatusLabel('weird'), 'weird');

// the three sections, in order, and only the ones that have rows
const grouped = view.groupMyListings([
  row({ id: 1, status: 'sold' }),
  row({ id: 2, status: 'active' }),
  row({ id: 3, status: 'hidden' }),
  row({ id: 4, status: 'active' }),
]);
eq('the list is split into نشط / تم البيع / مقفول', grouped.map((g) => g.key), ['active', 'sold', 'closed']);
eq('with the right rows in each', grouped.map((g) => g.rows.map((r) => r.id)), [[2, 4], [1], [3]]);
eq('an empty group is not shown', view.groupMyListings([row({ id: 9 })]).map((g) => g.key), ['active']);
eq('an empty list has no groups at all', view.groupMyListings([]), []);

// the cycle a screen sends with sold / repost
eq('the cycle comes off the card', view.expectedCycle(row({ sale_cycle: 7 })), 7);
eq('a card without a cycle sends null, which is what "not tracked" means', view.expectedCycle(row({ sale_cycle: null })), null);
eq('and a card from an older build sends null too', view.expectedCycle(row({ sale_cycle: undefined })), null);

// the server's answers, in the site's sentences
eq('a deleted ad', view.listingActionError({ status: 404 }), 'الإعلان ده اتحذف — مش موجود دلوقتي');
eq('an ad another tab already sold', view.listingActionError({ status: 400, code: 'already sold' }), 'الإعلان ده متسجل «اتباع» بالفعل');
eq('a repeat that answers with the existing sale', view.listingActionError({ already: true }), 'الإعلان ده متسجل «اتباع» بالفعل');
eq('a page older than the ad', view.listingActionError({ status: 409 }), 'الصفحة دي قديمة — الإعلان اتغيّر من تاب تاني. حدّث الصفحة وجرّب تاني');
eq('an ad under moderation', view.listingActionError({ status: 403, code: 'under moderation' }), 'الإعلان ده تحت المراجعة، مش هينفع يتسجل اتباع دلوقتي');
eq('a dropped connection is its own sentence', view.listingActionError({ status: 0 }), 'مش قادرين نوصل بالسيرفر دلوقتي — جرّب تاني');
eq('and anything else is the generic one', view.listingActionError({ status: 500 }), 'حصل خطأ، جرّب تاني');

// which state the screen is in
const st = (o) => view.myListingsState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: null, count: 2, ...o });
eq('a verified session with rows is the list', st({}), 'list');
eq('a lost verification hides the rows even when they are in memory', st({ stale: true }), 'unverified');
eq('an unverified startup is the retry card', st({ hasUser: false, unverified: true, count: 0 }), 'unverified');
eq('no session is the sign-in card', st({ hasUser: false, count: 0 }), 'signed-out');
eq('a failed load is the retryable error', st({ error: 'x' }), 'error');
eq('no rows is the empty state', st({ count: 0 }), 'empty');
eq('nothing fetched yet is loading', st({ fetching: true }), 'loading');

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-mylistings-data-'));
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
  const other = await signIn('0110' + stamp, 'حساب تاني');
  ok('two accounts signed in through the app\'s own OTP calls', !!seller.token && !!other.token);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة.', price, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, seller.token)).j?.id;
  const A = await publish('تليفزيون ٤٣ بوصة', 3000);
  const B2 = await publish('دراجة هوائية', 1500);
  const C = await publish('لابتوب مستعمل', 8000);
  ok('the seller published three ads', !!(A && B2 && C), JSON.stringify([A, B2, C]));

  // ---- the list itself ----
  api.setAuthToken(seller.token);
  const mine = await api.fetchMyListings();
  eq('my ads are exactly the three published', mine.listings.length, 3);
  ok('and none of them is somebody else\'s', mine.listings.every((l) => [A, B2, C].includes(l.id)));
  ok('each row carries the cycle a write needs', mine.listings.every((l) => l.sale_cycle !== undefined), JSON.stringify(mine.listings.map((l) => l.sale_cycle)));
  eq('every row of a fresh account is active, so the list has one section',
    view.groupMyListings(mine.listings).map((g) => g.key), ['active']);

  api.setAuthToken(other.token);
  eq('another account sees none of them', (await api.fetchMyListings()).listings.length, 0);
  api.setAuthToken(seller.token);

  // ---- 1. edit ----
  const beforeEdit = (await api.fetchMyListings()).listings.find((l) => l.id === A);
  const edited = await api.updateListing(A, {
    title: 'تليفزيون ٤٣ بوصة — سعر أقل',
    description: 'حالة ممتازة، استخدام خفيف.',
    price: 2600,
    category_id: beforeEdit.category_id,
    condition: beforeEdit.condition,
    governorate: beforeEdit.governorate,
    listing_type: 'sale',
    images: [],
  });
  ok('the edit is accepted', !!edited, JSON.stringify(edited));
  const afterEdit = await api.fetchListing(A);
  eq('the new title is what reads back', afterEdit.title, 'تليفزيون ٤٣ بوصة — سعر أقل');
  eq('and the new price', Number(afterEdit.price), 2600);
  const noFields = await settle(api.updateListing(A, {
    title: 'x', description: '', price: 2600, category_id: beforeEdit.category_id,
    condition: beforeEdit.condition, governorate: beforeEdit.governorate, listing_type: 'sale',
  }));
  ok('a title the server refuses comes back with the field named', !noFields.ok && noFields.error?.status === 400 && (noFields.error?.fields || []).includes('title'),
    JSON.stringify({ s: noFields.error?.status, f: noFields.error?.fields }));

  // ---- an edit must not wipe the ad's photos: the form sends the ad's own images back ----
  const { url: photoUrl } = await api.uploadImage(new Blob([PNG], { type: 'image/png' }));
  const withPhoto = (await call('/api/listings', 'POST', {
    title: 'كنبة تلاتة', description: 'حالة جيدة.', price: 4000, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale', images: [photoUrl],
  }, seller.token)).j?.id;
  const photoBefore = await api.fetchListing(withPhoto);
  eq('an ad published with a photo holds exactly that photo', photoBefore.images, [photoUrl]);
  await api.updateListing(withPhoto, {
    title: 'كنبة تلاتة — تعديل', description: 'حالة جيدة.', price: 4000,
    category_id: photoBefore.category_id ?? photoBefore.category?.id,
    condition: photoBefore.condition, governorate: photoBefore.governorate, listing_type: 'sale',
    images: photoBefore.images,
  });
  const photoAfter = await api.fetchListing(withPhoto);
  eq('editing the title keeps the photo, because the form sends it back', photoAfter.images, [photoUrl]);
  eq('and the title did change', photoAfter.title, 'كنبة تلاتة — تعديل');

  api.setAuthToken(other.token);
  const notMine = await settle(api.updateListing(A, {
    title: 'محاولة تعديل إعلان غيري', description: '', price: 100, category_id: beforeEdit.category_id,
    condition: beforeEdit.condition, governorate: beforeEdit.governorate, listing_type: 'sale',
  }));
  ok('editing somebody else\'s ad is refused by the server', !notMine.ok && notMine.error?.status === 403,
    JSON.stringify({ s: notMine.error?.status }));
  api.setAuthToken(seller.token);

  // ---- 2. sold, and the repeat ----
  const cardA = (await api.fetchMyListings()).listings.find((l) => l.id === A);
  const sold = await api.markListingSold(A, view.expectedCycle(cardA));
  ok('the ad is marked sold', !!sold?.ok && !sold?.already, JSON.stringify(sold));
  eq('and reads back as sold', (await api.fetchMyListings()).listings.find((l) => l.id === A)?.status, 'sold');
  const soldAgain = await api.markListingSold(A, view.expectedCycle(cardA));
  ok('a repeat answers with the sale that already exists instead of a second one', soldAgain?.already === true, JSON.stringify(soldAgain));
  eq('and the repeat is the sentence the site shows', view.listingActionError({ already: soldAgain?.already }), 'الإعلان ده متسجل «اتباع» بالفعل');

  // the sections follow the statuses the server just wrote
  const afterSold = (await api.fetchMyListings()).listings;
  // the rows inside a section keep the server's own order (newest first, which ties within a second),
  // so this compares the sections as sets of ids rather than pinning an order the server never promised
  eq('the sold ad moved to its own section',
    view.groupMyListings(afterSold).map((g) => [g.key, g.rows.map((r) => r.id).sort((x, y) => x - y)]),
    [['active', [B2, C, withPhoto].sort((x, y) => x - y)], ['sold', [A]]]);

  // ---- 3. a stale screen cannot act on a cycle that moved ----
  const soldCard = (await api.fetchMyListings()).listings.find((l) => l.id === A);
  const reposted = await api.repostListing(A, view.expectedCycle(soldCard));
  ok('reposting a sold ad brings it back on a new cycle', !!reposted?.ok && reposted?.new_cycle === true, JSON.stringify(reposted));
  const staleSold = await settle(api.markListingSold(A, view.expectedCycle(soldCard)));
  ok('a page still holding the old cycle is refused with 409', !staleSold.ok && staleSold.error?.status === 409,
    JSON.stringify({ s: staleSold.error?.status, c: staleSold.error?.code }));
  eq('and says the page is older than the ad', view.listingActionError(staleSold.error || {}),
    'الصفحة دي قديمة — الإعلان اتغيّر من تاب تاني. حدّث الصفحة وجرّب تاني');

  // ---- 4. duplicate ----
  const copy = await api.duplicateListing(B2);
  ok('duplicating gives a new ad id', !!copy?.id && copy.id !== B2, JSON.stringify(copy));
  const copyRow = await api.fetchListing(copy.id);
  eq('the copy starts from the same title', copyRow.title, 'دراجة هوائية');
  ok('and it belongs to the same seller, so it can be edited', copyRow.seller?.id === seller.user.id, JSON.stringify(copyRow.seller?.id));

  // ---- 5. feature ----
  const featured = await api.featureListing(B2);
  ok('featuring is accepted', !!featured?.ok, JSON.stringify(featured));
  ok('and the ad reads back as featured', !!(await api.fetchMyListings()).listings.find((l) => l.id === B2)?.featured);

  // ---- 6. delete ----
  const del = await api.deleteListing(C);
  ok('deleting is accepted', !!del?.ok, JSON.stringify(del));
  ok('and the ad is gone from my list', !(await api.fetchMyListings()).listings.some((l) => l.id === C));
  const delAgain = await settle(api.deleteListing(C));
  ok('a second delete is a 404, which the screen turns into "the ad was deleted"',
    !delAgain.ok && delAgain.error?.status === 404 && view.listingActionError(delAgain.error) === 'الإعلان ده اتحذف — مش موجود دلوقتي',
    JSON.stringify({ s: delAgain.error?.status }));

  // ---- the screen's guards, at the source ----
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  const screen = src('app/my-listings.tsx');
  ok('the list is read through the session guard', screen.includes('readPrivate(fetchMyListings)'));
  ok('and a superseded read is dropped instead of painted', screen.includes('isSuperseded(e)'));
  ok('the actions come from the shared rules, not from the screen', screen.includes('listingActions(l)'));
  ok('delete asks before it deletes', screen.includes('setConfirmFor(l)') && screen.includes('mylistings-confirm-delete'));
  ok('a second tap is refused by the ref guard', screen.includes('inFlight.current !== null'));
  ok('the edit move opens the same form with the ad id', screen.includes("params: { edit: String(l.id) }"));
  ok('the account screen links to it', src('app/(tabs)/account.tsx').includes('router.push(\'/my-listings\')'));
  ok('the account screen no longer claims the feature is missing', !src('app/(tabs)/account.tsx').includes('لسه مش في التطبيق'));
  ok('the form saves with PUT when it is editing', src('app/(tabs)/sell.tsx').includes('updateListing(String(edit), body)'));
  ok('and it fills itself from the stored ad through the guard', src('app/(tabs)/sell.tsx').includes('readPrivate(() => fetchListing(String(edit)))'));
  // the form always sends `images`; if the edit did not prefill them, saving a title change would delete the photos
  ok('the edit form prefills the ad\'s own photos', src('app/(tabs)/sell.tsx').includes('setImages(l.images?.length ? l.images : l.image ? [l.image] : [])'));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
