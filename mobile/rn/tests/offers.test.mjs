// Offers, driven through the two modules the app ships: src/api.ts (the network calls) and
// src/offers-view.ts (what a row is allowed to show). No renderer, no test framework: the same node
// process compiles the TypeScript, boots the real server on synthetic data, signs two accounts in with
// the app's own OTP calls, and checks both the flags the server sends and the buttons the screen builds
// from them.
//
//   node tests/offers.test.mjs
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

// ---- the app's own source, compiled the way the app compiles it ----
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-offers-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), path.join(APP_DIR, 'src', 'offers-view.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js')) || !fs.existsSync(path.join(out, 'offers-view.js'))) {
  console.log('FAIL the app modules did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const view = await import(path.join(out, 'offers-view.js'));
const keys = (o) => view.offerActions(o).map((a) => a.key);

// ---- the rules, on rows the screen can meet ----
// A row builder: only the fields the rules read, so a rule that starts reading something new shows up
// as an undefined here rather than passing silently.
const row = (o) => ({
  id: 1, listing_id: 1, listing_title: 'إعلان', listing_price: 1000, listing_status: 'active',
  amount: 900, counter_amount: null, note: null, status: 'pending', role: 'seller',
  other_party: null, buyer_confirmed_at: null, created_at: '', respondable: true, actionable: true, ...o,
});

// the live seller's choice on a pending offer
eq('a live pending offer gives the seller accept, counter and decline', keys(row({})), ['accept', 'counter', 'decline']);
eq('the counter button is the web page\'s own word', view.offerActions(row({}))[1].label, 'فاصل');

// the sold ad with a pending offer: decline stays, accept and counter go
eq('on a sold ad the seller keeps decline and nothing that moves the deal',
  keys(row({ listing_status: 'sold', actionable: false })), ['decline']);
ok('and the sold row is still respondable, so the decline is not hidden',
  row({ listing_status: 'sold', actionable: false }).respondable === true);

// the buyer's side
eq('a pending offer gives the buyer only withdraw', keys(row({ role: 'buyer' })), ['withdraw']);
eq('a sold ad does not take the buyer\'s withdraw away',
  keys(row({ role: 'buyer', listing_status: 'sold', actionable: false })), ['withdraw']);
eq('the seller\'s counter asks the buyer to agree, naming the counter price',
  view.offerActions(row({ role: 'buyer', status: 'counter_pending', amount: 500 })).map((a) => a.label),
  ['وافق على 500 ج.م', 'رفض']);
eq('a counter on a sold ad leaves the buyer only decline',
  keys(row({ role: 'buyer', status: 'counter_pending', actionable: false })), ['decline']);
eq('the seller who wrote the counter gets no button on it', keys(row({ status: 'counter_pending' })), []);

// the handover
eq('the buyer confirms receipt on an accepted deal', keys(row({ role: 'buyer', status: 'accepted', actionable: false })), ['confirm']);
eq('a confirmed deal has nothing left to tap',
  keys(row({ role: 'buyer', status: 'accepted', actionable: false, buyer_confirmed_at: '2026-12-10 20:00:00' })), []);
eq('the seller waits for the buyer instead of confirming his own handover',
  keys(row({ role: 'seller', status: 'accepted', actionable: false })), []);
eq('a closed offer has no buttons at all', keys(row({ status: 'declined' })), []);
eq('a withdrawn offer has no buttons at all', keys(row({ status: 'withdrawn', role: 'buyer' })), []);
eq('the row a counter replaced has no buttons at all', keys(row({ status: 'countered' })), []);

// the read-only row: an older deal, and the one line that explains it
const older = row({ role: 'buyer', status: 'pending', respondable: false, actionable: false });
eq('an older deal shows no buttons', keys(older), []);
eq('an older deal says why it cannot be actioned', view.offerHint(older), 'صفقة أقدم — للعرض فقط، مش قابلة للتنفيذ');
ok('a live row carries no read-only line', view.offerHint(row({})) === null);
eq('the seller is told he is waiting on the buyer', view.offerHint(row({ status: 'counter_pending' })), 'مستني رد المشتري');
eq('a confirmed deal says so once', view.offerHint(row({ status: 'accepted', buyer_confirmed_at: '2026-12-10 20:00:00' })), '✅ اتأكد الاستلام');
eq('a server code becomes the sentence the web page shows',
  view.offerErrorText({ code: 'listing not active', status: 409 }), 'الإعلان ده خلص أو اتشال — مش هينفع تكمّل عليه');
eq('an unknown code still says something a person can read', view.offerErrorText({ status: 500 }), 'حصل خطأ، جرّب تاني');

// ---- the real server ----
const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-offers-data-'));
const env = { ...process.env, SOUQ_DATA_DIR: dataDir, PORT: String(PORT), SOUQ_TEST_HARNESS: '1', SOUQ_DEMO_CODES: '1', SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000' };
delete env.SOUQ_DB;
const seeded = spawnSync(process.execPath, ['server/seed.js', '--force'], { cwd: SERVER_DIR, env, encoding: 'utf8' });
ok('the demo data seeded', seeded.status === 0, (seeded.stderr || '').slice(0, 200));

process.env.EXPO_PUBLIC_API_BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { cwd: SERVER_DIR, env, stdio: 'ignore' });
const B = `http://127.0.0.1:${PORT}`;

let up = false;
const deadline = Date.now() + 30000;
while (Date.now() < deadline && !up) {
  try { const r = await fetch(`${B}/api/meta`); up = r.ok; } catch { /* booting */ }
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

const settle = async (promise) => {
  try { return { ok: true, value: await promise }; } catch (e) { return { ok: false, error: e }; }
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

  // signed out first: the screen's retryable-error path starts here
  api.setAuthToken(null);
  const anon = await settle(api.fetchMyOffers());
  ok('signed out, the offers call fails instead of returning an empty list', !anon.ok && anon.error?.status === 401,
    JSON.stringify({ ok: anon.ok, status: anon.error?.status }));

  const seller = await signIn('0109' + stamp, 'بائع');
  const sellerToken = seller.token;
  const buyer1 = await signIn('0110' + stamp, 'مشتري أول');
  const buyer2 = await signIn('0111' + stamp, 'مشتري تاني');
  const buyer3 = await signIn('0112' + stamp, 'مشتري تالت');
  const buyer4 = await signIn('0113' + stamp, 'مشتري رابع');
  const buyer5 = await signIn('0115' + stamp, 'مشتري خامس');
  const stranger = await signIn('0114' + stamp, 'غريب');
  ok('six accounts signed in through the app\'s own calls',
    !!(sellerToken && buyer1.token && buyer2.token && buyer3.token && buyer4.token && buyer5.token && stranger.token));

  // the empty state: a brand-new account has nothing
  api.setAuthToken(stranger.token);
  const none = await api.fetchMyOffers();
  eq('a fresh account gets an empty offers list', (none.offers || []).length, 0);

  const meta = (await call('/api/meta')).j;
  const publish = async (title, price) => {
    const r = await call('/api/listings', 'POST', {
      title, description: 'حالة جيدة.', price, category_id: meta.categories[0].id,
      condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
    }, sellerToken);
    return r.j?.id || r.j?.listing_id;
  };
  const L1 = await publish('تليفزيون ٤٣ بوصة', 3000);
  const L2 = await publish('دراجة هوائية', 1500);
  const L3 = await publish('لابتوب مستعمل', 8000);
  ok('the seller published three listings', !!(L1 && L2 && L3), JSON.stringify([L1, L2, L3]));

  const offer = async (lid, tok, amount) => {
    const r = await call(`/api/listings/${lid}/offers`, 'POST', { amount }, tok);
    return r.j?.id;
  };

  // --- a pending offer, seen from both sides ---
  const o1 = await offer(L1, buyer1.token, 2500);
  ok('the buyer made an offer through the app', !!o1, String(o1));

  api.setAuthToken(sellerToken);
  const sellerList = await api.fetchMyOffers();
  const s1 = (sellerList.offers || []).find((o) => o.id === o1);
  ok('the seller sees the offer on his own list', !!s1);
  eq('the seller is told his role', s1?.role, 'seller');
  eq('the offer names the buyer', s1?.other_party?.name, 'مشتري أول');
  eq('the offer carries the listing title', s1?.listing_title, 'تليفزيون ٤٣ بوصة');
  ok('a live pending offer is respondable and actionable', s1?.respondable === true && s1?.actionable === true,
    JSON.stringify({ r: s1?.respondable, a: s1?.actionable }));
  eq('so the screen gives the seller accept, counter and decline', keys(s1), ['accept', 'counter', 'decline']);

  api.setAuthToken(buyer1.token);
  const b1 = (await api.fetchMyOffers()).offers.find((o) => o.id === o1);
  eq('the buyer is told his role', b1?.role, 'buyer');
  eq('the offer names the seller', b1?.other_party?.name, 'بائع');
  eq('so the screen gives the buyer withdraw only', keys(b1), ['withdraw']);

  // the wrong side of each action is refused, not silently accepted
  const buyerAccept = await settle(api.respondToOffer(o1, 'accept'));
  ok('the buyer cannot accept his own offer', !buyerAccept.ok && buyerAccept.error?.status === 403,
    JSON.stringify({ s: buyerAccept.error?.status, c: buyerAccept.error?.code }));
  api.setAuthToken(sellerToken);
  const sellerWithdraw = await settle(api.respondToOffer(o1, 'withdraw'));
  ok('the seller cannot withdraw the buyer\'s offer', !sellerWithdraw.ok && sellerWithdraw.error?.status === 403,
    String(sellerWithdraw.error?.status));

  // a stranger sees nothing of it
  api.setAuthToken(stranger.token);
  eq('another account does not see the offer', (await api.fetchMyOffers()).offers.length, 0);

  // decline closes it out
  api.setAuthToken(sellerToken);
  await api.respondToOffer(o1, 'decline');
  const declined = (await api.fetchMyOffers()).offers.find((o) => o.id === o1);
  eq('the decline lands', declined?.status, 'declined');
  eq('a declined offer has no buttons', keys(declined), []);

  // --- accept, then the handover ---
  const o2 = await offer(L1, buyer2.token, 2800);
  ok('a second buyer offered on the same ad', !!o2, String(o2));
  api.setAuthToken(sellerToken);
  await api.respondToOffer(o2, 'accept');
  const afterAccept = (await api.fetchMyOffers()).offers.find((o) => o.id === o2);
  eq('the accept lands', afterAccept?.status, 'accepted');
  eq('the ad is sold', afterAccept?.listing_status, 'sold');
  ok('an accepted deal is still respondable but no longer actionable',
    afterAccept?.respondable === true && afterAccept?.actionable === false,
    JSON.stringify({ r: afterAccept?.respondable, a: afterAccept?.actionable }));

  // the double tap: a second accept is refused, and the row does not move twice
  const again = await settle(api.respondToOffer(o2, 'accept'));
  ok('a repeated accept is refused instead of applying twice', !again.ok && again.error?.code === 'offer already answered',
    JSON.stringify({ s: again.error?.status, c: again.error?.code }));
  const stillAccepted = (await api.fetchMyOffers()).offers.find((o) => o.id === o2);
  eq('and the row is still a single accepted deal', stillAccepted?.status, 'accepted');

  api.setAuthToken(buyer2.token);
  const b2 = (await api.fetchMyOffers()).offers.find((o) => o.id === o2);
  eq('the buyer sees an accepted deal to confirm', keys(b2), ['confirm']);
  const confirmed = await api.confirmOfferReceipt(o2);
  ok('the buyer confirms receipt', confirmed?.ok === true && confirmed?.confirmed === true, JSON.stringify(confirmed));
  const afterConfirm = (await api.fetchMyOffers()).offers.find((o) => o.id === o2);
  ok('the row now carries the confirmation time', !!afterConfirm?.buyer_confirmed_at, String(afterConfirm?.buyer_confirmed_at));
  eq('a confirmed deal has no buttons left', keys(afterConfirm), []);
  const twice = await settle(api.confirmOfferReceipt(o2));
  ok('a repeated confirmation is refused', !twice.ok && twice.error?.code === 'already confirmed',
    JSON.stringify({ s: twice.error?.status, c: twice.error?.code }));

  // --- a sold ad with a pending offer: decline and withdraw stay, accept and counter go ---
  const o3 = await offer(L2, buyer3.token, 1200);
  const soldDirect = await call(`/api/listings/${L2}/sold`, 'POST', {}, sellerToken);
  ok('the seller marked the ad sold directly', soldDirect.s === 200, String(soldDirect.s));
  api.setAuthToken(sellerToken);
  const s3 = (await api.fetchMyOffers()).offers.find((o) => o.id === o3);
  ok('the offer on the sold ad is still respondable', s3?.respondable === true);
  eq('but it can no longer move the deal', s3?.actionable, false);
  eq('so the seller keeps decline only', keys(s3), ['decline']);
  const lateAccept = await settle(api.respondToOffer(o3, 'accept'));
  ok('an accept on the sold ad is refused by the server too', !lateAccept.ok && lateAccept.error?.status === 409,
    JSON.stringify({ s: lateAccept.error?.status, c: lateAccept.error?.code }));

  api.setAuthToken(buyer3.token);
  const b3 = (await api.fetchMyOffers()).offers.find((o) => o.id === o3);
  eq('the buyer keeps withdraw on the sold ad', keys(b3), ['withdraw']);
  await api.respondToOffer(o3, 'withdraw');
  const withdrawn = (await api.fetchMyOffers()).offers.find((o) => o.id === o3);
  eq('the withdraw lands', withdrawn?.status, 'withdrawn');

  // --- the counter flow ---
  const o4 = await offer(L3, buyer4.token, 7000);
  api.setAuthToken(sellerToken);
  const counter = await api.respondToOffer(o4, 'counter', 7500);
  ok('the seller countered', counter?.ok === true, JSON.stringify(counter));
  api.setAuthToken(buyer4.token);
  const b4 = (await api.fetchMyOffers()).offers.find((o) => o.status === 'counter_pending' && o.listing_id === L3);
  ok('the buyer receives the counter as a row of its own', !!b4, JSON.stringify((await api.fetchMyOffers()).offers.map((o) => o.status)));
  eq('the counter row carries the counter price', b4?.amount, 7500);
  eq('and asks the buyer to agree to that price', keys(b4), ['accept', 'decline']);
  eq('with the price in the button', view.offerActions(b4)[0].label, 'وافق على 7,500 ج.م');
  const oldRow = (await api.fetchMyOffers()).offers.find((o) => o.id === o4);
  eq('the row the counter replaced is closed out', oldRow?.status, 'countered');
  eq('and has no buttons', keys(oldRow), []);
  await api.respondToOffer(b4.id, 'accept');
  const agreed = (await api.fetchMyOffers()).offers.find((o) => o.id === b4.id);
  eq('the buyer agreed, so the deal is accepted', agreed?.status, 'accepted');
  eq('at the counter price', agreed?.amount, 7500);

  // --- repost: yesterday's negotiation becomes history ---
  api.setAuthToken(sellerToken);
  const repost = await call(`/api/listings/${L1}/repost`, 'POST', {}, sellerToken);
  ok('the seller relisted the sold ad', repost.s === 200 && repost.j?.new_cycle === true,
    JSON.stringify({ s: repost.s, c: repost.j?.new_cycle }));
  const history = (await api.fetchMyOffers()).offers.filter((o) => o.listing_id === L1);
  ok('the old rows are all still listed', history.length >= 2, String(history.length));
  ok('and every one of them is read-only now', history.every((o) => o.respondable === false && o.actionable === false),
    JSON.stringify(history.map((o) => ({ id: o.id, r: o.respondable, a: o.actionable }))));
  ok('none of them offers a button', history.every((o) => keys(o).length === 0), JSON.stringify(history.map(keys)));
  ok('and each says why', history.every((o) => view.offerHint(o) === 'صفقة أقدم — للعرض فقط، مش قابلة للتنفيذ'));
  const staleRespond = await settle(api.respondToOffer(history[0].id, 'decline'));
  ok('a tap on one of them would be refused by the server', !staleRespond.ok && staleRespond.error?.status === 409,
    JSON.stringify({ s: staleRespond.error?.status, c: staleRespond.error?.code }));

  // --- the live negotiation that the ad closes under ---
  // This is the row that would show a button on a stale page: a pending offer whose own status and role
  // both say "withdraw", on a listing that has since moved to a new sale cycle.
  const o5 = await offer(L1, buyer5.token, 2000);
  ok('a new buyer offered on the relisted ad', !!o5, String(o5));
  api.setAuthToken(buyer5.token);
  const b5 = (await api.fetchMyOffers()).offers.find((o) => o.id === o5);
  ok('while it is live the buyer can still withdraw', b5?.respondable === true && keys(b5).length === 1, JSON.stringify(keys(b5)));
  api.setAuthToken(sellerToken);
  await call(`/api/listings/${L1}/sold`, 'POST', {}, sellerToken);
  const soldUnder = (await api.fetchMyOffers()).offers.find((o) => o.id === o5);
  ok('selling the ad keeps the negotiation respondable but frozen',
    soldUnder?.respondable === true && soldUnder?.actionable === false,
    JSON.stringify({ r: soldUnder?.respondable, a: soldUnder?.actionable }));
  const relisted = await call(`/api/listings/${L1}/repost`, 'POST', {}, sellerToken);
  ok('the seller relisted once more', relisted.s === 200 && relisted.j?.new_cycle === true, String(relisted.s));
  api.setAuthToken(buyer5.token);
  const orphan = (await api.fetchMyOffers()).offers.find((o) => o.id === o5);
  ok('the old negotiation is still on the buyer\'s list', !!orphan);
  ok('and it is now read-only on both flags',
    orphan?.respondable === false && orphan?.actionable === false,
    JSON.stringify({ r: orphan?.respondable, a: orphan?.actionable }));
  eq('so the withdraw button a stale page would show is gone', keys(orphan), []);
  eq('and the row says it is an older deal', view.offerHint(orphan), 'صفقة أقدم — للعرض فقط، مش قابلة للتنفيذ');
  const lateWithdraw = await settle(api.respondToOffer(o5, 'withdraw'));
  ok('a stale withdraw is refused by the server', !lateWithdraw.ok && lateWithdraw.error?.status === 409,
    JSON.stringify({ s: lateWithdraw.error?.status, c: lateWithdraw.error?.code }));
  // --- the two entry paths: the thread cards, and the listing page's own offers block ---
  // (docs/gaps.md #13: the cards ride in the thread in time order; the server keeps no offer-to-message link.)
  {
    const L4 = await publish('موبايل قديم', 1200);
    ok('a fresh listing for the entry-path cases', !!L4, String(L4));

    // the buyer opens the thread from the listing page, with the app's own call
    api.setAuthToken(buyer2.token);
    const chat = await api.startChat(L4);
    ok('opening the chat from a listing returns the thread', !!chat?.conversation_id, JSON.stringify(chat));
    const again = await api.startChat(L4);
    eq('opening it twice lands in the same thread instead of a second one', again.conversation_id, chat.conversation_id);

    // and offers from the listing page
    const made = await api.makeOffer(L4, 1000, 'لو ممكن');
    ok('the buyer offered from the listing page', !!made?.id, JSON.stringify(made));
    const dup = await settle(api.makeOffer(L4, 950));
    ok('a second live offer on the same ad is refused by the server', !dup.ok && dup.error?.status === 409,
      JSON.stringify({ s: dup.error?.status, c: dup.error?.code }));

    // the thread carries it, with the flags the endpoint has always sent
    const thread = await api.fetchConversation(chat.conversation_id);
    const inThread = (thread.offers || []).find((o) => o.id === made.id);
    ok('the thread carries the offer the app used to drop', !!inThread, JSON.stringify((thread.offers || []).map((o) => o.id)));
    ok('and it is live on both flags', inThread?.respondable === true && inThread?.actionable === true,
      JSON.stringify(inThread && { r: inThread.respondable, a: inThread.actionable }));
    eq('the thread row carries no role of its own - the screen derives it', 'role' in (inThread || {}), false);

    // the buyer's card
    const buyerRow = view.threadOfferRow(inThread, buyer2.user.id);
    eq('the buyer\'s card on his own offer offers withdraw', view.offerActions(buyerRow).map((a) => a.key), ['withdraw']);
    eq('and the card says the offer is his', view.offerProposer(inThread, buyer2.user.id, 'بائع'), 'انت');

    // the seller's card, same row, same thread
    api.setAuthToken(sellerToken);
    const sellerThread = await api.fetchConversation(chat.conversation_id);
    const sellerRaw = (sellerThread.offers || []).find((o) => o.id === made.id);
    eq('the seller\'s card on the same offer offers the three moves',
      view.offerActions(view.threadOfferRow(sellerRaw, seller.user.id)).map((a) => a.key), ['accept', 'counter', 'decline']);
    eq('and the card names the buyer', view.offerProposer(sellerRaw, seller.user.id, sellerThread.other_party?.name), 'مشتري تاني');

    // the seller accepts from the thread; the buyer's card becomes the handover
    const accepted = await api.respondToOffer(made.id, 'accept');
    ok('the seller accepted from the thread', accepted?.status === 'accepted', JSON.stringify(accepted));
    api.setAuthToken(buyer2.token);
    const after = await api.fetchConversation(chat.conversation_id);
    const afterRow = view.threadOfferRow((after.offers || []).find((o) => o.id === made.id), buyer2.user.id);
    eq('after the accept the buyer\'s card asks to confirm receipt', view.offerActions(afterRow).map((a) => a.key), ['confirm']);

    // the listing page block: each side sees only its own rows, filtered to this ad
    const buyerMine = view.listingOffers((await api.fetchMyOffers()).offers, L4);
    ok('the listing page shows the buyer his own offer on this ad',
      buyerMine.length === 1 && buyerMine[0].id === made.id, JSON.stringify(buyerMine.map((o) => o.id)));
    eq('and nothing from another listing leaks into it', buyerMine.every((o) => Number(o.listing_id) === Number(L4)), true);
    api.setAuthToken(sellerToken);
    const sellerMine = view.listingOffers((await api.fetchMyOffers()).offers, L4);
    ok('the seller sees the same offer as one he received', sellerMine.some((o) => o.id === made.id && o.role === 'seller'));
    api.setAuthToken(stranger.token);
    eq('a stranger sees no offers on an ad that is not his', view.listingOffers((await api.fetchMyOffers()).offers, L4).length, 0);

    // the seller's own ad takes neither a chat nor an offer
    api.setAuthToken(sellerToken);
    const self = await settle(api.startChat(L4));
    ok('the server refuses a chat with yourself', !self.ok && self.error?.status === 400,
      JSON.stringify({ s: self.error?.status, c: self.error?.code }));
    const selfOffer = await settle(api.makeOffer(L4, 1000));
    ok('and an offer on your own ad', !selfOffer.ok && selfOffer.error?.status === 400,
      JSON.stringify({ s: selfOffer.error?.status, c: selfOffer.error?.code }));
  }

  // a card the screen forgets to draw is a feature nobody has: the two entry paths are checked at the source
  const src = (p) => fs.readFileSync(path.join(APP_DIR, p), 'utf8');
  ok('the chat thread draws its cards from the offers the endpoint returns', src('app/chat/[id].tsx').includes('conv?.offers'));
  ok('and decides them with the same rules as the offers screen', src('app/chat/[id].tsx').includes('threadOfferRow('));
  ok('the listing page reads its offers through the session guard', src('app/listing/[id].tsx').includes('readPrivate(fetchMyOffers)'));
  ok('and filters them to this listing', src('app/listing/[id].tsx').includes('listingOffers('));
  ok('the listing page opens a real chat instead of the placeholder',
    src('app/listing/[id].tsx').includes('startChat(') && !src('app/listing/[id].tsx').includes('لسه مش جاهزين'));
  // no card before verification: the thread's retry branch is decided before the list that carries the cards
  const chatSrc = src('app/chat/[id].tsx');
  ok('the thread decides the unverified state before it draws anything, cards included',
    chatSrc.indexOf('stale ?') > -1 && chatSrc.indexOf('stale ?') < chatSrc.indexOf('ListFooterComponent'),
    JSON.stringify({ stale: chatSrc.indexOf('stale ?'), cards: chatSrc.indexOf('ListFooterComponent') }));

} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
