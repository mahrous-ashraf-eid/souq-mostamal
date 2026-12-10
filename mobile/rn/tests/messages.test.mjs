// Messages, driven through the module the app ships: sign in two accounts with the app's own OTP
// calls, open a real thread, send, read, and confirm the stranger's screen would get a 404.
//
//   node tests/messages.test.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(SERVER_DIR, 'server', 'index.js'))) {
  console.log(`FAIL the server project is not at ${SERVER_DIR} (set SOUQ_SERVER_DIR)`);
  process.exit(1);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-msg-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'api.ts'), '--outDir', out, '--module', 'esnext',
  '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'], { cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'api.js'))) {
  console.log('FAIL api.ts did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}

const net = await import('node:net');
const PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-msg-data-'));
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

try {
  const api = await import(path.join(out, 'api.js'));
  const stamp = String(Date.now()).slice(-7);

  // the app's own sign-in path: start an OTP, confirm the demo code it was given
  const signIn = async (phone, name) => {
    const started = await api.otpStart(phone);
    const done = await api.otpConfirm(phone, started.demo_code);
    // the token has to be in place before any authenticated call, including the name update
    api.setAuthToken(done.token, done.refresh_token || null);
    if (!done.user.name) await api.updateName(name);
    return done;
  };

  const seller = await signIn('0109' + stamp, 'بائع');
  const sellerToken = seller.token;
  const buyer = await signIn('0110' + stamp, 'مشتري');
  const buyerToken = buyer.token;
  const stranger = await signIn('0111' + stamp, 'غريب');
  const strangerToken = stranger.token;
  ok('three accounts signed in through the app\'s own calls', !!(sellerToken && buyerToken && strangerToken));

  const meta = (await call('/api/meta')).j;
  const listing = await call('/api/listings', 'POST', {
    title: 'طاولة خشب مستعملة', description: 'خشب زان، حالة جيدة.',
    price: 900, category_id: meta.categories[0].id, condition: 'جيد', governorate: meta.governorates[0], listing_type: 'sale',
  }, sellerToken);
  const listingId = listing.j?.id || listing.j?.listing_id;
  ok('the seller published a listing', !!listingId, JSON.stringify(listing.j).slice(0, 120));

  const chat = await call(`/api/listings/${listingId}/chat`, 'POST', {}, buyerToken);
  const convId = chat.j?.conversation_id;
  ok('the buyer opened a conversation', !!convId, JSON.stringify(chat.j).slice(0, 120));

  // the app's message API, as the buyer
  api.setAuthToken(buyerToken);
  const before = await api.fetchConversations();
  ok('the buyer\'s list shows the thread with the seller name and the listing',
    (before.conversations || []).some((c) => c.id === convId && c.other_party?.name && c.listing_title === 'طاولة خشب مستعملة'),
    JSON.stringify(before.conversations?.[0] || {}).slice(0, 160));

  await api.sendMessage(convId, 'الطاولة لسه موجودة؟');
  const view = await api.fetchConversation(convId);
  ok('the sent message comes back in the thread', view.messages.some((m) => m.body === 'الطاولة لسه موجودة؟'));
  ok('the thread carries the listing and the other party',
    view.listing?.title === 'طاولة خشب مستعملة' && view.other_party?.name === 'بائع', JSON.stringify({ l: view.listing?.title, p: view.other_party?.name }));
  ok('the buyer is told his role', view.role === 'buyer', String(view.role));

  // the seller answers; the buyer's list must now show one unread
  api.setAuthToken(sellerToken);
  await api.sendMessage(convId, 'أيوه موجودة');
  const sellerView = await api.fetchConversation(convId);
  ok('the seller reads the same thread', sellerView.messages.length === 2 && sellerView.role === 'seller', String(sellerView.messages.length));

  api.setAuthToken(buyerToken);
  const unreadList = await api.fetchConversations();
  const mine = (unreadList.conversations || []).find((c) => c.id === convId);
  ok('the buyer sees one unread message', mine?.unread === 1, String(mine?.unread));
  ok('the list shows the last message as the preview', mine?.last_message === 'أيوه موجودة', String(mine?.last_message));

  await api.markConversationRead(convId);
  const afterRead = await api.fetchConversations();
  ok('marking read clears the badge', (afterRead.conversations || []).find((c) => c.id === convId)?.unread === 0,
    String((afterRead.conversations || []).find((c) => c.id === convId)?.unread));

  // the stranger: the screen must get the 404 it turns into "المحادثة دي مش موجودة"
  api.setAuthToken(strangerToken);
  const strangerList = await api.fetchConversations();
  ok('the stranger\'s list is empty', (strangerList.conversations || []).length === 0, String(strangerList.conversations?.length));
  let code = null;
  try { await api.fetchConversation(convId); } catch (e) { code = e.code; }
  ok('the stranger\'s thread read is a 404', code === 404, String(code));

  // an empty message must not be sent
  api.setAuthToken(buyerToken);
  const empty = await call(`/api/conversations/${convId}/messages`, 'POST', { body: '   ' }, buyerToken);
  ok('an empty message is refused', empty.s === 400, String(empty.s));
} finally {
  try { server.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
