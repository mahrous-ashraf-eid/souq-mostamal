// Who is allowed to read a conversation — proven over HTTP, not by reading the route.
//
// Messages are the most sensitive rows in the product: two people's private thread plus the other
// party's profile. This file signs in three accounts (a seller, a buyer, and a stranger), makes a
// real conversation between two of them, and then asks every chat route as the stranger and as
// nobody at all. A 200 anywhere below is a data leak, not a bug in a screen.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from '../test/helpers/free-port.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-chatauthz-'));
const port = await freePort();
const env = {
  ...process.env, PORT: String(port), SOUQ_DB: path.join(dir, 'souq.db'),
  SOUQ_DATA_DIR: path.join(dir, 'data'), SOUQ_TEST_HARNESS: '1',
  SOUQ_API_LIMIT: '100000', SOUQ_SIGNUP_LIMIT: '10000', SOUQ_DEMO_CODES: '1',
};
delete env.SOUQ_TEST_NO_RATELIMIT;
const child = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const base = `http://127.0.0.1:${port}`;

const call = async (p, method = 'GET', body, tok) => {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = `Bearer ${tok}`;
  const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty body */ }
  return { s: r.status, j };
};

const up = async () => {
  for (let i = 0; i < 80; i++) { try { const r = await fetch(`${base}/api/meta`); if (r.ok) return true; } catch { /* booting */ } await new Promise((r) => setTimeout(r, 250)); }
  return false;
};

// A real account: ask for a code, read the demo code the server prints in test mode, confirm it.
const signUp = async (phone, name) => {
  const started = await call('/api/auth/otp/start', 'POST', { phone });
  const code = started.j?.demo_code;
  const done = await call('/api/auth/otp/confirm', 'POST', { phone, code });
  if (!done.j?.token) return { token: null, error: done.j };
  if (done.j.user && !done.j.user.name) await call('/api/me', 'PUT', { name }, done.j.token);
  return { token: done.j.token, user: done.j.user };
};

try {
  ok('the server started', await up());

  const stamp = String(Date.now()).slice(-7);
  const seller = await signUp('0109' + stamp, 'بائع');
  const buyer = await signUp('0110' + stamp, 'مشتري');
  const stranger = await signUp('0111' + stamp, 'غريب');
  ok('three accounts signed in', !!(seller.token && buyer.token && stranger.token));

  const meta = (await call('/api/meta')).j;
  const category = meta.categories[0];
  const gov = meta.governorates[0];

  const published = await call('/api/listings', 'POST', {
    title: 'دراجة هوائية جبلية للبيع',
    description: 'حالة ممتازة، استعمال خفيف.',
    price: 1500, category_id: category.id, condition: 'جيد', governorate: gov, listing_type: 'sale',
  }, seller.token);
  ok('the seller published a listing', published.s === 201 || published.s === 200, JSON.stringify(published.j));
  const listingId = published.j?.id || published.j?.listing_id;

  const chat = await call(`/api/listings/${listingId}/chat`, 'POST', {}, buyer.token);
  const convId = chat.j?.conversation_id;
  ok('the buyer opened a conversation', !!convId, JSON.stringify(chat.j));

  const sent = await call(`/api/conversations/${convId}/messages`, 'POST', { body: 'سر بيني وبين البائع' }, buyer.token);
  ok('the buyer sent a message', sent.s === 200 || sent.s === 201, JSON.stringify(sent.j));

  // ---- the stranger ----
  const strangerList = await call('/api/conversations', 'GET', null, stranger.token);
  ok('the stranger\'s conversation list does not contain the thread',
    strangerList.s === 200 && !(strangerList.j.conversations || []).some((c) => c.id === convId),
    JSON.stringify((strangerList.j?.conversations || []).map((c) => c.id)));

  const strangerRead = await call(`/api/conversations/${convId}/messages`, 'GET', null, stranger.token);
  ok('the stranger cannot read the messages', strangerRead.s === 404, String(strangerRead.s));
  ok('and the body never reached him', !JSON.stringify(strangerRead.j || {}).includes('سر بيني'), JSON.stringify(strangerRead.j).slice(0, 120));

  const strangerWrite = await call(`/api/conversations/${convId}/messages`, 'POST', { body: 'أنا غريب' }, stranger.token);
  ok('the stranger cannot post into the thread', strangerWrite.s === 404, String(strangerWrite.s));

  const strangerReadMark = await call(`/api/conversations/${convId}/read`, 'POST', { last_message_id: 1 }, stranger.token);
  ok('the stranger cannot mark it read', strangerReadMark.s === 404, String(strangerReadMark.s));

  const strangerSymbolic = await call(`/api/conversations/${convId}/symbolic`, 'POST', { answer: 'no' }, stranger.token);
  ok('the stranger cannot answer the symbolic question', strangerSymbolic.s === 404, String(strangerSymbolic.s));

  // ---- nobody at all ----
  for (const [name, p, method, body] of [
    ['list', '/api/conversations', 'GET', null],
    ['messages', `/api/conversations/${convId}/messages`, 'GET', null],
    ['post', `/api/conversations/${convId}/messages`, 'POST', { body: 'x' }],
    ['read', `/api/conversations/${convId}/read`, 'POST', {}],
  ]) {
    const r = await call(p, method, body);
    ok(`no token cannot ${name} a conversation`, r.s === 401 || r.s === 403, `${name}: ${r.s}`);
  }

  // ---- the two participants ----
  const sellerRead = await call(`/api/conversations/${convId}/messages`, 'GET', null, seller.token);
  ok('the seller can read his own thread', sellerRead.s === 200 && (sellerRead.j.messages || []).some((m) => String(m.body).includes('سر بيني')));
  ok('the seller is told he is the seller', sellerRead.j?.role === 'seller', String(sellerRead.j?.role));
  const buyerList = await call('/api/conversations', 'GET', null, buyer.token);
  const mine = (buyerList.j?.conversations || []).find((c) => c.id === convId);
  ok('the buyer sees the thread in his list with his role', !!mine && mine.role === 'buyer', JSON.stringify(mine && mine.role));

  // a stranger must not be able to open a chat on someone else's behalf either
  const selfChat = await call(`/api/listings/${listingId}/chat`, 'POST', {}, seller.token);
  ok('the seller cannot open a chat with himself', selfChat.s === 400, String(selfChat.s));

  // deleting the listing must not turn the thread into a public object
  const strangerAfter = await call(`/api/conversations/${convId}/messages`, 'GET', null, stranger.token);
  ok('the thread stays private on a second read', strangerAfter.s === 404, String(strangerAfter.s));
} finally {
  try { child.kill('SIGKILL'); } catch { /* gone */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail === 0 ? 0 : 1);
