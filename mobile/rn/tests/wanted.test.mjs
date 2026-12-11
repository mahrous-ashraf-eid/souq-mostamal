// «اطلبها», through src/wanted-view.ts (the rules and every sentence) and src/api.ts (the six calls), then a real
// server where a buyer posts, a seller answers with their own ad, and the refusals hold.
//
//   node tests/wanted.test.mjs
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

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-wanted-'));
const tsc = spawnSync('npx', ['tsc',
  path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'wanted-view.ts'),
  path.join(APP_DIR, 'src', 'offers-view.ts'), path.join(APP_DIR, 'src', 'arabic-count.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'wanted-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
// Node's ESM loader wants the extension the TypeScript source leaves out
for (const f of ['wanted-view.js', 'offers-view.js']) {
  const fp = path.join(out, f);
  if (fs.existsSync(fp)) fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace(/from '\.\/([a-z-]+)'/g, "from './$1.js'"));
}
const view = await import(path.join(out, 'wanted-view.js'));

// ---- which face the screen shows ----
const st = (o) => view.wantedState({ fetching: false, error: null, count: 2, ...o });
eq('posts are the list', st({}), 'list');
eq('nothing fetched yet is the spinner', st({ fetching: true, count: 0 }), 'loading');
eq('a failed read is the retry card', st({ error: 'x', count: 0 }), 'error');
eq('no posts is the empty state', st({ count: 0 }), 'empty');

// ---- the budget is money, and "no ceiling" is a sentence ----
eq('a budget is formatted like a price', view.budgetText(5000), 'ميزانية لحد 5,000 ج.م');
eq('no budget says so instead of "0 ج.م"', view.budgetText(0), view.BUDGET_ANY);
eq('a missing budget says the same', view.budgetText(null), view.BUDGET_ANY);
eq('the field takes digits only', view.cleanBudget('12a3'), '123');
eq('and is capped so a fat finger cannot send a huge number', view.cleanBudget('1234567890123').length, 9);
eq('an empty field is no ceiling', view.budgetValue(''), 0);
eq('a real number is kept', view.budgetValue('2500'), 2500);

// ---- who may answer a post ----
const can = (o) => view.canOffer({ hasUser: true, userId: 7, postUserId: 9, ...o });
eq('a signed-in stranger may answer', can({}), true);
eq('the person who posted it may not', can({ postUserId: 7 }), false);
eq('a signed-out reader may not', can({ hasUser: false }), false);
eq('an account with no id may not', can({ userId: null }), false);

// ---- the post form ----
eq('a title of two characters is not enough', view.postReady({ title: 'اب', categoryId: '3' }), false);
eq('three is', view.postReady({ title: 'لابتوب', categoryId: '3' }), true);
eq('and a category is required', view.postReady({ title: 'لابتوب', categoryId: '' }), false);
eq('spaces are not a title', view.postReady({ title: '   ', categoryId: 3 }), false);

// ---- every answer the server can give, in words ----
eq('a post the server refused', view.postError(400), view.POST_CHECK);
eq('no session to post with', view.postError(401), view.SIGNED_OUT_TEXT);
eq('a server that fell over', view.postError(500), view.POST_FAILED);
eq('an offer on a post that closed', view.offerError(404), view.OFFER_GONE);
eq('an offer with somebody else\'s ad', view.offerError(403), view.OFFER_NOT_YOURS);
eq('an offer with an ad that is not active', view.offerError(400), view.OFFER_NOT_ACTIVE);
eq('an offer that failed for another reason', view.offerError(500), view.OFFER_FAILED);
eq('every sentence is Arabic, none is a raw status', [view.POST_CHECK, view.OFFER_GONE, view.OFFER_NOT_YOURS, view.OFFER_FAILED]
  .every((s) => /[\u0600-\u06FF]/.test(s) && !/error|failed/i.test(s)), true);

// ---- the toggle says what it will do next ----
eq('an open post offers to close', view.closeLabel('open'), view.CLOSE_CTA);
eq('a closed post offers to reopen', view.closeLabel('closed'), view.REOPEN_CTA);
eq('and the status word follows', [view.statusWord('open'), view.statusWord('closed')], [view.OPEN_LABEL, view.CLOSED_LABEL]);

// ---- the count in the app's counted-noun form ----
eq('one post', view.postsCount(1), 'طلب واحد');
eq('two posts', view.postsCount(2), 'طلبين');
eq('five posts', view.postsCount(5), '5 طلبات');
eq('twelve posts', view.postsCount(12), '12 طلب');

// ---- the screen's guards, at the source ----
const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
const screen = src('app/wanted.tsx');
ok('the list reads through the session guard', screen.includes('readPrivate(() => fetchWanted())'));
ok('posting goes through the guard', screen.includes('readPrivate(() => postWanted({'));
ok('offering goes through the guard', screen.includes('readPrivate(() => offerOnWanted(offerFor.id, listingId))'));
ok('closing and deleting go through it too', screen.includes('readPrivate(() => toggleWantedClosed(post.id))') && screen.includes('readPrivate(() => deleteWanted(post.id))'));
ok('a second tap is refused',
  (screen.match(/if \([^\n]*inFlight\.current[^\n]*\) return;/g) || []).length === 4 &&
  (screen.match(/inFlight\.current = false/g) || []).length === 4);
ok('a superseded answer is dropped', screen.includes('isSuperseded(e)'));
ok('the submit button is off until the form is ready', screen.includes('disabled={!postReady({ title, categoryId }) || busy}'));
ok('the budget hint is the same sentence the card uses', screen.includes('budgetText(budgetValue(budget))'));
ok('the account screen has the door', src('app/(tabs)/account.tsx').includes('testID="account-wanted-link"'));
// The public board carries open posts only. Without reading my own closed ones back, «افتحه تاني» could never
// appear on any card - the chip and the reopen button would be unreachable code with a screenshot nobody can take.
ok('the board reads my own posts back too', screen.includes('readPrivate(() => fetchMyWanted())'));
ok('so a closed post of mine stays on the board', screen.includes('setPosts([...mineClosed, ...open])'));
ok('and only the open ones are counted in the intro line',
  screen.includes('postsCount(openCount)') && screen.includes("posts.filter((p) => p.status === 'open').length"));

// ---- a real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-wanted-data-'));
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
  const buyer = await signIn('0122' + stamp, 'مشتري محتاج');
  const seller = await signIn('0123' + stamp, 'بايع');
  const other = await signIn('0124' + stamp, 'بايع تاني');
  ok('three accounts signed in through the app\'s own OTP calls', !!buyer.token && !!seller.token && !!other.token);

  const meta = (await call('/api/meta')).j;
  const catId = meta.categories[0].id;
  const publish = async (title, price, tok) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة.', price, category_id: catId,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, tok)).j?.id;
  const sellerAd = await publish('لابتوب للبيع', 7000, seller.token);
  const otherAd = await publish('لابتوب تاني', 6500, other.token);
  ok('two sellers published an ad each', !!(sellerAd && otherAd), JSON.stringify([sellerAd, otherAd]));

  // ---- a post ----
  api.setAuthToken(buyer.token);
  const made = await api.postWanted({ title: 'مطلوب لابتوب للشغل', category_id: catId, max_budget: 5000, governorate: meta.governorates[0], description: 'i5 أو أحسن' });
  ok('the buyer posted what they need', !!made.id, JSON.stringify(made));
  const listed = (await api.fetchWanted()).posts;
  const mine = listed.find((p) => p.id === made.id);
  ok('and it is on the public list', !!mine, JSON.stringify(listed.map((p) => p.id)));
  eq('with the budget it was posted with', mine.max_budget, 5000);
  ok('and the poster\'s name, so a seller knows who they are answering', !!mine.user_name, JSON.stringify(mine.user_name));
  eq('the budget reads as money', view.budgetText(mine.max_budget), 'ميزانية لحد 5,000 ج.م');

  // the poster cannot answer their own post, and the app hides the button before the server has to refuse it
  eq('the poster is not offered the button', view.canOffer({ hasUser: true, userId: buyer.user.id, postUserId: mine.user_id }), false);

  // ---- a seller answers ----
  api.setAuthToken(seller.token);
  const answered = await api.offerOnWanted(made.id, sellerAd);
  ok('a seller answered with their own ad', answered?.ok === true, JSON.stringify(answered));
  const notes = (await call('/api/my/notifications', 'GET', undefined, buyer.token)).j;
  ok('the buyer was told', notes.notifications.some((n) => n.kind === 'wanted'), JSON.stringify(notes.notifications.map((n) => n.kind)));

  // ---- the refusals ----
  const notMine = await settle(api.offerOnWanted(made.id, otherAd));
  ok('answering with somebody else\'s ad is refused', !notMine.ok && notMine.error?.status === 403, JSON.stringify(notMine.error?.status));
  eq('and reads as "not your ad"', view.offerError(notMine.error?.status || 0), view.OFFER_NOT_YOURS);

  api.setAuthToken(other.token);
  const hidden = await publish('إعلان هيتشال', 900, other.token);
  const admin = await signIn('01000000000', 'مدير');
  const hid = await call(`/api/admin/listings/${hidden}/status`, 'POST', { status: 'hidden' }, admin.token);
  ok('an admin hid the ad', hid.s === 200, JSON.stringify(hid.j));
  api.setAuthToken(other.token);
  const onHidden = await settle(api.offerOnWanted(made.id, hidden));
  ok('answering with an ad that is not active is refused', !onHidden.ok && [400, 403].includes(onHidden.error?.status || 0), JSON.stringify(onHidden.error?.status));

  // ---- closing and reopening ----
  api.setAuthToken(buyer.token);
  await api.toggleWantedClosed(made.id);
  const afterClose = (await api.fetchWanted()).posts.find((p) => p.id === made.id);
  ok('a closed post leaves the public list', !afterClose, JSON.stringify(afterClose?.id));
  const mineStill = (await api.fetchMyWanted()).posts.find((p) => p.id === made.id);
  ok('while my own list still carries it, closed', mineStill?.status === 'closed', JSON.stringify(mineStill?.status));
  api.setAuthToken(seller.token);
  const onClosed = await settle(api.offerOnWanted(made.id, sellerAd));
  ok('and cannot be answered any more', !onClosed.ok && onClosed.error?.status === 404, JSON.stringify(onClosed.error?.status));
  eq('which reads as "gone"', view.offerError(onClosed.error?.status || 0), view.OFFER_GONE);
  api.setAuthToken(buyer.token);
  await api.toggleWantedClosed(made.id);
  ok('reopening puts it back', !!(await api.fetchWanted()).posts.find((p) => p.id === made.id));

  // ---- only the owner closes or deletes ----
  api.setAuthToken(seller.token);
  const strangerClose = await settle(api.toggleWantedClosed(made.id));
  ok('a stranger cannot close it', !strangerClose.ok && strangerClose.error?.status === 403, JSON.stringify(strangerClose.error?.status));
  const strangerDelete = await settle(api.deleteWanted(made.id));
  ok('and cannot delete it', !strangerDelete.ok && strangerDelete.error?.status === 403, JSON.stringify(strangerDelete.error?.status));

  api.setAuthToken(buyer.token);
  await api.deleteWanted(made.id);
  ok('the owner can delete it', !(await api.fetchWanted()).posts.find((p) => p.id === made.id));

  // ---- the form's own refusals ----
  const shortTitle = await settle(api.postWanted({ title: 'اب', category_id: catId }));
  ok('a title that is too short is refused', !shortTitle.ok && shortTitle.error?.status === 400, JSON.stringify(shortTitle.error?.status));
  const noCat = await settle(api.postWanted({ title: 'مطلوب حاجة', category_id: 999999 }));
  ok('a category that does not exist is refused', !noCat.ok && noCat.error?.status === 400, JSON.stringify(noCat.error?.status));

  // ---- no session, no post ----
  api.setAuthToken(null);
  const anon = await settle(api.postWanted({ title: 'مطلوب حاجة', category_id: catId }));
  ok('posting without a session is refused', !anon.ok && anon.error?.status === 401, JSON.stringify(anon.error?.status));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
