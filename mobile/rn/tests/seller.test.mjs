// «بروفايل البائع» and the rating after a closed deal, through the modules the app ships: src/seller-view.ts (every
// rule the screen follows) and src/api.ts (the two reads and the rating itself).
//
//   node tests/seller.test.mjs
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

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-seller-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'seller-view.ts'), path.join(APP_DIR, 'src', 'arabic-count.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'seller-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
// Node's ESM loader wants the extension the TypeScript source leaves out; Metro resolves it either way, so the
// specifier is only rewritten in the compiled copy this test imports.
for (const f of ['seller-view.js']) {
  const fp = path.join(out, f);
  if (fs.existsSync(fp)) fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace(/from '\.\/([a-z-]+)'/g, "from './$1.js'"));
}
const view = await import(path.join(out, 'seller-view.js'));
const seller = (o = {}) => ({
  id: 1, name: 'منى', governorate: 'الغربية', member_since: '2025-06-01 10:00:00', deals_completed: 4,
  activity: 'today', rating_avg: 4.5, rating_count: 3, active_listings: 2, trusted: true, verified: false,
  response_mins: 30, response_bucket: 'fast', ...o,
});

// ---- which state the page is in ----
const st = (o) => view.sellerState({ fetching: false, error: null, summary: seller(), ...o });
eq('a seller with a summary is the page', st({}), 'ready');
eq('nothing fetched yet is the spinner', st({ fetching: true, summary: null }), 'loading');
eq('a failed read is the retry card', st({ error: 'x', summary: null }), 'error');
eq('an id the server does not know is "not found", not an error', st({ summary: null }), 'notfound');
eq('and a summary the server sent wins over a stale error flag only when there is no error', st({ error: null }), 'ready');

// ---- the stars, the same way the site fills them ----
eq('4.5 rounds up to five filled', view.starString(4.5), '★★★★★');
eq('4.4 rounds down to four', view.starString(4.4), '★★★★☆');
eq('5 is five filled', view.starString(5), '★★★★★');
eq('1 is one filled', view.starString(1), '★☆☆☆☆');
eq('no rating is five empty stars', view.starString(null), '☆☆☆☆☆');
eq('a rating row of 3 stars', view.starString(3), '★★★☆☆');
eq('the average is shown with its count', view.ratingCountText(4.5, 3), '4.5 (3 تقييمات)');
eq('no average is the empty sentence, not "0 (0)"', view.ratingCountText(null, 0), view.NO_RATING_BADGE);

// ---- the buckets the server sends, in words ----
eq('online', view.activityLabel('online'), 'نشط الآن');
eq('today', view.activityLabel('today'), 'نشط النهاردة');
eq('this week', view.activityLabel('week'), 'نشط الأسبوع ده');
eq('older is not shown at all', view.activityLabel('older'), '');
eq('hidden activity says nothing', view.activityLabel(null), '');
eq('fast replies', view.responseLabel('fast'), 'بيرد بسرعة');
eq('replies in hours', view.responseLabel('hours'), 'بيرد في خلال ساعات');
eq('slow replies', view.responseLabel('slow'), 'بيرد ببطء');
eq('no replies to measure says nothing', view.responseLabel(null), '');

// ---- "member since", counted from the account's start ----
const now = new Date('2026-12-10T12:00:00Z');
eq('a month and a bit reads in days', view.memberSinceLabel('2026-11-25 10:00:00', now), '15 يوم');
eq('five months reads in months', view.memberSinceLabel('2026-07-10 10:00:00', now), '5 شهور');
eq('a year and a half reads in years', view.memberSinceLabel('2025-06-01 10:00:00', now), 'سنة واحدة');
eq('three years reads in years', view.memberSinceLabel('2023-12-01 10:00:00', now), '3 سنين');
eq('a start date in the future says nothing', view.memberSinceLabel('2027-01-01 00:00:00', now), '');
eq('a missing start date says nothing', view.memberSinceLabel(null, now), '');

// ---- who may rate ----
const can = (o) => view.canRateNow({ hasUser: true, canRate: true, myRating: null, ...o });
eq('a signed-in buyer with a closed deal may rate', can({}), true);
eq('a stranger with no closed deal may not', can({ canRate: false }), false);
eq('a signed-out reader may not', can({ hasUser: false }), false);
eq('someone who already rated sees their rating instead of the button', can({ myRating: { stars: 4 } }), false);
eq('and the rating they gave is spelled out', view.RATE_YOURS_ALREADY(4), 'تقييمك: ★★★★☆');

// ---- every answer the sheet has to say out loud ----
eq('a second rating on the same ad', view.ratingError(409), view.RATE_DUP);
eq('a rating with no closed deal', view.ratingError(403), view.RATE_NO_DEAL);
eq('a server that fell over', view.ratingError(500), view.RATE_FAILED);
eq('and no status at all', view.ratingError(0), view.RATE_FAILED);

// ---- the comment the server will keep ----
eq('a short comment is kept as typed', view.cleanComment(' تعامل محترم '), ' تعامل محترم ');
eq('a long comment is cut at the server\'s own 500', view.cleanComment('x'.repeat(700)).length, 500);
eq('the counter follows the cut', view.commentCount('x'.repeat(700)), '500/500');
eq('an empty comment is allowed', view.cleanComment(''), '');
eq('stars are whole numbers 1..5', [0, 1, 3, 5, 6, 2.5].map(view.validStars), [false, true, true, true, false, false]);
eq('the save button is off while it works', view.rateDisabled({ busy: true, stars: 5 }), true);
eq('and off for a star count the server would refuse', view.rateDisabled({ busy: false, stars: 0 }), true);
eq('and on when it can be sent', view.rateDisabled({ busy: false, stars: 4 }), false);

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-seller-data-'));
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
  const owner = await signIn('0116' + stamp, 'منى البائعة');
  const buyer = await signIn('0117' + stamp, 'مشتري');
  const stranger = await signIn('0118' + stamp, 'غريب');
  ok('three accounts signed in through the app\'s own OTP calls', !!owner.token && !!buyer.token && !!stranger.token);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة، استخدام خفيف.', price, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, owner.token)).j?.id;
  const L = await publish('تكييف ١.٥ حصان', 6500);
  const L2 = await publish('مروحة سقف', 400);
  ok('the seller published two ads', !!(L && L2), JSON.stringify([L, L2]));

  // the profile the app reads, before anyone rated
  api.setAuthToken(buyer.token);
  const empty = await api.fetchSellerProfile(owner.user.id);
  ok('the profile comes back with a summary', !!empty.summary && empty.summary.name === 'منى البائعة', JSON.stringify(empty.summary?.name));
  eq('and no ratings yet', empty.ratings.length, 0);
  eq('with no average to show', empty.summary.rating_avg, null);
  const ads = await api.fetchSellerListings(owner.user.id);
  eq('the seller page lists that seller\'s ads and nobody else\'s', ads.map((l) => l.id).sort((a, b) => a - b), [L, L2].sort((a, b) => a - b));

  // a stranger cannot rate: no closed deal
  const detail = await api.fetchListing(L);
  ok('a stranger is not offered the rating', detail.can_rate === false, JSON.stringify(detail.can_rate));
  const refused = await settle(api.rateSeller(owner.user.id, L, 5, 'تمام'));
  ok('and the server refuses a rating with no closed deal', !refused.ok && refused.error?.status === 403, JSON.stringify(refused.error?.status));

  // close the deal: offer -> accept -> buyer confirms receipt
  const made = (await call(`/api/listings/${L}/offers`, 'POST', { amount: 6000, note: 'كاش النهاردة' }, buyer.token)).j;
  const accepted = (await call(`/api/offers/${made.id}/respond`, 'POST', { action: 'accept' }, owner.token)).j;
  ok('the seller accepted the offer', !!accepted, JSON.stringify(accepted));
  const confirmed = (await call(`/api/offers/${made.id}/confirm`, 'POST', {}, buyer.token)).j;
  ok('the buyer confirmed receipt, so the deal is closed', confirmed?.ok === true, JSON.stringify(confirmed));

  const nowRateable = await api.fetchListing(L);
  ok('the ad now offers the rating', nowRateable.can_rate === true, JSON.stringify(nowRateable.can_rate));
  eq('and shows no rating of mine yet', nowRateable.my_rating_of_seller, null);

  const rated = await api.rateSeller(owner.user.id, L, 5, 'بائع أمين والجهاز زي الوصف');
  ok('the rating is saved', rated?.ok === true, JSON.stringify(rated));
  const twice = await settle(api.rateSeller(owner.user.id, L, 4, 'تاني'));
  ok('a second rating for the same ad is refused', !twice.ok && twice.error?.status === 409, JSON.stringify(twice.error?.status));

  const after = await api.fetchSellerProfile(owner.user.id);
  eq('the profile now holds one rating', after.ratings.length, 1);
  eq('with the stars the buyer gave', after.ratings[0].stars, 5);
  ok('and the words that came with it', /أمين/.test(after.ratings[0].comment || ''), after.ratings[0].comment);
  ok('and the rater\'s name, not an id', after.ratings[0].rater_name === 'مشتري', after.ratings[0].rater_name);
  eq('the average is the one rating', after.summary.rating_avg, 5);
  eq('and the count is one', after.summary.rating_count, 1);

  const mine = await api.fetchListing(L);
  eq('the ad remembers what I gave it', mine.my_rating_of_seller?.stars, 5);
  ok('so the button is replaced by my own rating', !view.canRateNow({ hasUser: true, canRate: !!mine.can_rate, myRating: mine.my_rating_of_seller }));

  // another closed deal on the other ad is a separate rating, and the average follows both
  const made2 = (await call(`/api/listings/${L2}/offers`, 'POST', { amount: 350 }, buyer.token)).j;
  await call(`/api/offers/${made2.id}/respond`, 'POST', { action: 'accept' }, owner.token);
  await call(`/api/offers/${made2.id}/confirm`, 'POST', {}, buyer.token);
  await api.rateSeller(owner.user.id, L2, 3, 'المروحة كانت مستعملة أكتر من الوصف');
  const both = await api.fetchSellerProfile(owner.user.id);
  eq('two ratings on two ads are both kept', both.ratings.length, 2);
  eq('newest first', both.ratings[0].stars, 3);
  eq('and the average is the mean of the two', both.summary.rating_avg, 4);

  // a profile that does not exist is an empty summary, not a crash
  const missing = await api.fetchSellerProfile(999999);
  eq('an id nobody has answers with no summary', missing.summary, null);

  // ---- the screens' guards, at the source ----
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  const screen = src('app/seller/[id].tsx');
  ok('the profile reads through the session guard', screen.includes('readPrivate(() => Promise.all(['));
  ok('a superseded read is dropped', screen.includes('isSuperseded(e)'));
  ok('the four states are all drawn', ['seller-loading', 'seller-error', 'seller-notfound', 'seller-list'].every((t) => screen.includes(t)));
  ok('the summary is one testable block', screen.includes('testID="seller-summary"'));
  ok('and each rating is a row', screen.includes('testID={`seller-rating-${i}`}'));
  const detailSrc = src('app/listing/[id].tsx');
  ok('the seller card opens the profile', detailSrc.includes('testID="listing-seller-link"'));
  ok('the rating sheet exists', detailSrc.includes('testID="listing-rate-sheet"'));
  ok('it saves through the session guard', detailSrc.includes('readPrivate(() => rateSeller('));
  ok('a second tap is refused by the ref guard', detailSrc.includes('if (rateInFlight.current || !data?.seller) return;'));
  ok('the save button is disabled while it works', detailSrc.includes('disabled={rateDisabled({ busy: rateBusy, stars: rateStars })}'));
  ok('every server answer is said out loud', detailSrc.includes('ratingError((e as { status?: number }).status || 0)'));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
