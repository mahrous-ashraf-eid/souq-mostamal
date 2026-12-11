// «الإشعارات», driven through the two modules the app ships: src/api.ts (the calls) and src/notifications-view.ts
// (which chip shows a row, what each kind looks like, where «افتح» goes, and the four preference groups).
//
//   node tests/notifications.test.mjs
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

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-notif-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'notifications-view.ts'), path.join(APP_DIR, 'src', 'arabic-count.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'notifications-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
// Node's ESM loader wants the extension the TypeScript source leaves out; Metro resolves it either way, so the
// specifier is only rewritten in the compiled copy this test imports.
for (const f of ['notifications-view.js']) {
  const fp = path.join(out, f);
  if (fs.existsSync(fp)) fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace(/from '\.\/([a-z-]+)'/g, "from './$1.js'"));
}
const view = await import(path.join(out, 'notifications-view.js'));
const row = (o) => ({ id: 1, kind: 'info', title: 'إشعار', body: null, link: null, read_at: null, created_at: '2026-12-10 20:00:00', ...o });

// ---- which chip shows a row (the site's four chips, the site's grouping) ----
const feed = [
  row({ id: 1, kind: 'message' }),
  row({ id: 2, kind: 'offer' }),
  row({ id: 3, kind: 'deal' }),
  row({ id: 4, kind: 'wanted' }),
  row({ id: 5, kind: 'saved_search' }),
  row({ id: 6, kind: 'price_drop' }),
  row({ id: 7, kind: 'moderation' }),
];
eq('the chips are the site\'s four', view.NOTIFICATION_FILTERS.map((f) => f.key), ['all', 'messages', 'offers', 'alerts']);
eq('«الكل» shows everything', view.filterNotifications(feed, 'all').map((n) => n.id), [1, 2, 3, 4, 5, 6, 7]);
eq('«رسايل» shows messages only', view.filterNotifications(feed, 'messages').map((n) => n.id), [1]);
eq('«عروض» takes an offer, a closed deal and a wanted match', view.filterNotifications(feed, 'offers').map((n) => n.id), [2, 3, 4]);
eq('«تنبيهات» takes a saved-search hit and a price drop', view.filterNotifications(feed, 'alerts').map((n) => n.id), [5, 6]);
eq('a moderation notice is on no chip but «الكل»', view.filterNotifications(feed, 'offers').some((n) => n.kind === 'moderation'), false);

// ---- the icon per kind, and a bell for anything new ----
eq('a message', view.notificationIcon('message'), 'chatbubble-ellipses-outline');
eq('a price drop', view.notificationIcon('price_drop'), 'trending-down-outline');
eq('a kind the app has never seen', view.notificationIcon('something_new'), 'notifications-outline');

// ---- where «افتح» goes: the server writes web paths ----
eq('an offers link', view.appRouteForLink('/my/offers'), '/offers');
eq('a listings link', view.appRouteForLink('/my/listings'), '/my-listings');
eq('a rentals link lands on the ads list', view.appRouteForLink('/my/rentals'), '/my-listings');
eq('a listing link', view.appRouteForLink('/listing/12'), '/listing/12');
eq('a chat link', view.appRouteForLink('/chat/3'), '/chat/3');
eq('the site writes its own links with a hash too', view.appRouteForLink('#/my/offers'), '/offers');
eq('a screen the app does not have gets no button at all', view.appRouteForLink('/wanted/5'), null);
eq('and no link is no button', view.appRouteForLink(null), null);

// ---- the site's relative time, in its words, read as UTC ----
const T = Date.parse('2026-12-10T21:00:00Z');
eq('a fresh notification', view.timeAgoAr('2026-12-10 20:59:40', T), 'دلوقتي');
eq('five minutes', view.timeAgoAr('2026-12-10 20:55:00', T), 'من 5 دقايق');
eq('three hours', view.timeAgoAr('2026-12-10 18:00:00', T), 'من 3 ساعات');
eq('two days', view.timeAgoAr('2026-12-08 21:00:00', T), 'من يومين');
// the server's stamps carry no zone. Read as Cairo local time this one would be three hours old.
eq('an hour-old stamp is one hour old, not three', view.timeAgoAr('2026-12-10 20:00:00', T), 'من ساعة واحدة');
eq('a stamp that already carries a zone is left alone', view.timeAgoAr('2026-12-10T20:00:00Z', T), 'من ساعة واحدة');
eq('an empty stamp says nothing', view.timeAgoAr(null, T), '');

// ---- the number on the badge ----
eq('nothing unread is no badge', view.unreadBadge(0), null);
eq('a negative count is no badge', view.unreadBadge(-4), null);
eq('five unread', view.unreadBadge(5), '5');
eq('ninety-nine is still a number', view.unreadBadge(99), '99');
eq('past a hundred it stops growing', view.unreadBadge(120), '99+');

// ---- which state the screen is in ----
const st = (o) => view.notificationsState({ ready: true, fetching: false, hasUser: true, unverified: false, stale: false, error: null, count: 2, ...o });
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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-notif-data-'));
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
  const admin = await signIn('01000000000', 'مدير');
  ok('three accounts signed in through the app\'s own OTP calls', !!seller.token && !!buyer.token && !!admin.token);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => (await call('/api/listings', 'POST', {
    title, description: 'حالة جيدة.', price, category_id: meta.categories[0].id,
    condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, seller.token)).j?.id;
  const L1 = await publish('تليفزيون ٤٣ بوصة', 3000);
  const L2 = await publish('دراجة هوائية', 1500);
  ok('the seller published two ads', !!(L1 && L2), JSON.stringify([L1, L2]));

  // the three things that actually ring a seller's bell: an offer, a message, and a moderation notice
  const offer = await call(`/api/listings/${L1}/offers`, 'POST', { amount: 2500, note: 'معايا ٢٥٠٠ كاش' }, buyer.token);
  ok('the buyer made an offer', offer.s < 300, JSON.stringify(offer.s));
  const conv = (await call(`/api/listings/${L1}/chat`, 'POST', {}, buyer.token)).j?.conversation_id;
  const msg = await call(`/api/conversations/${conv}/messages`, 'POST', { body: 'لسه متاح؟' }, buyer.token);
  ok('and sent a message', msg.s < 300, JSON.stringify(msg.s));
  const hid = await call(`/api/admin/listings/${L2}/status`, 'POST', { status: 'hidden' }, admin.token);
  ok('the moderator hid the second ad', hid.s < 300, JSON.stringify(hid.s));

  // ---- the feed ----
  api.setAuthToken(seller.token);
  const feed1 = await api.fetchNotifications();
  const kinds = feed1.notifications.map((n) => n.kind);
  ok('the seller has notifications', feed1.notifications.length >= 3, JSON.stringify(kinds));
  ok('an offer rang', kinds.includes('offer'), JSON.stringify(kinds));
  ok('a message rang', kinds.includes('message'), JSON.stringify(kinds));
  ok('a moderation notice rang', kinds.includes('moderation'), JSON.stringify(kinds));
  ok('the unread count is the server\'s own count', feed1.unread === feed1.notifications.filter((n) => !n.read_at).length,
    JSON.stringify({ unread: feed1.unread, fromRows: feed1.notifications.filter((n) => !n.read_at).length }));
  ok('every row has a title and a time', feed1.notifications.every((n) => n.title && n.created_at), JSON.stringify(feed1.notifications[0]));
  const offerRow = feed1.notifications.find((n) => n.kind === 'offer');
  eq('the offer row points at the offers page, and the app knows that route',
    [offerRow?.link, view.appRouteForLink(offerRow?.link)], ['/my/offers', '/offers']);

  // ---- reading it clears the badge, and only after the rows are in hand ----
  const before = feed1.unread;
  ok('there was something unread to clear', before > 0, String(before));
  await api.markNotificationsRead();
  const feed2 = await api.fetchNotifications();
  eq('after marking, nothing is unread', feed2.unread, 0);
  ok('and every row carries its read time', feed2.notifications.every((n) => !!n.read_at), JSON.stringify(feed2.notifications.map((n) => n.read_at)));
  eq('the rows themselves are still there', feed2.notifications.length, feed1.notifications.length);

  // ---- one notification at a time ----
  // a second message, not a second offer: the server keeps one live offer per buyer per ad and answers 409
  const second = await call(`/api/conversations/${conv}/messages`, 'POST', { body: 'وفي حد تاني؟' }, buyer.token);
  ok('a second message arrives', second.s < 300, JSON.stringify(second.s));
  const feed3 = await api.fetchNotifications();
  eq('it is unread', feed3.unread, 1);
  const one = feed3.notifications.find((n) => !n.read_at);
  await api.markNotificationsRead(one.id);
  const feed4 = await api.fetchNotifications();
  eq('marking that one leaves the badge at zero', feed4.unread, 0);
  ok('and only that row was touched', feed4.notifications.find((n) => n.id === one.id)?.read_at !== null);

  // ---- another account sees none of it ----
  api.setAuthToken(buyer.token);
  const buyerFeed = await api.fetchNotifications();
  const sellerIds = new Set(feed1.notifications.map((x) => x.id));
  ok('the buyer has none of the seller\'s notifications', buyerFeed.notifications.every((n) => !sellerIds.has(n.id)),
    JSON.stringify(buyerFeed.notifications.map((n) => n.id)));

  // ---- the four preference groups ----
  const prefs1 = await api.fetchNotificationPrefs();
  eq('a fresh account has everything on', prefs1.prefs, { messages: true, offers: true, search_alerts: true, listing_updates: true });
  const serverGroups = (await call('/api/me/notification-prefs', 'GET', undefined, buyer.token)).j.groups;
  eq('and the app\'s four groups are exactly the server\'s groups',
    view.PREF_GROUPS.map((g) => g.key).sort(), (serverGroups || []).slice().sort());
  const off = await api.updateNotificationPrefs({ messages: false });
  eq('turning messages off is accepted', off?.prefs?.messages, false);
  const prefs2 = await api.fetchNotificationPrefs();
  eq('and it is stored', prefs2.prefs, { messages: false, offers: true, search_alerts: true, listing_updates: true });
  const unknown = await settle(api.updateNotificationPrefs({ not_a_group: true }));
  ok('a group the server does not know is refused', !unknown.ok && unknown.error?.status === 400 && unknown.error?.code === 'unknown group',
    JSON.stringify({ s: unknown.error?.status, c: unknown.error?.code }));
  const wrongType = await settle(api.updateNotificationPrefs({ offers: 'yes' }));
  ok('a value that is not a boolean is refused', !wrongType.ok && wrongType.error?.status === 400,
    JSON.stringify({ s: wrongType.error?.status, c: wrongType.error?.code }));
  eq('and the screen has one sentence for a refused preference', view.prefsError(), 'ماتحفظش، جرّب تاني');
  const prefs3 = await api.fetchNotificationPrefs();
  eq('a refused write changed nothing', prefs3.prefs, { messages: false, offers: true, search_alerts: true, listing_updates: true });

  // ---- no session, no feed ----
  api.setAuthToken(null);
  const anon = await settle(api.fetchNotifications());
  ok('without a session the feed is refused', !anon.ok && anon.error?.status === 401, JSON.stringify({ s: anon.error?.status }));

  // ---- the screen's guards, at the source ----
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  const screen = src('app/notifications.tsx');
  ok('the feed is read through the session guard', screen.includes('readPrivate(fetchNotifications)'));
  ok('and a superseded read is dropped instead of painted', screen.includes('isSuperseded(e)'));
  // the badge must not clear on a feed that never arrived
  ok('marking read happens after the rows are on screen',
    screen.indexOf('setFeed(data)') >= 0 && screen.indexOf('setFeed(data)') < screen.indexOf('markNotificationsRead()'));
  ok('and only when something was unread', /if \(data\.unread > 0\)/.test(screen));
  ok('the preference toggle puts the switch back when the server refuses', screen.includes('setPrefs(before)') && screen.includes('prefsError()'));
  ok('a second tap on a switch is refused while one is saving', screen.includes('if (!prefs || prefsBusy) return'));
  ok('«افتح» only exists for a route the app has', screen.includes('const route = appRouteForLink(n.link)'));
  ok('the badge number comes from the one store', screen.includes('setUnread(data.unread)'));
  const account = src('app/(tabs)/account.tsx');
  ok('the account screen has the notifications row', account.includes('testID="account-notifications-link"'));
  ok('with the unread count on it', account.includes('unreadBadge(unread)') && account.includes('account-notifications-badge'));
  const layout = src('app/(tabs)/_layout.tsx');
  ok('the account tab carries the badge', layout.includes('tabBarBadge'));
  ok('and the layout reads the feed through the guard once per launch', layout.includes('readPrivate(fetchNotifications)'));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
