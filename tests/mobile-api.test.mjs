// Mobile API: phone verification over a swappable SMS provider, multipart uploads, the live
// channel (SSE) with resume, read pointers, and device registration.
//   node test/with-server.cjs tests/mobile-api.test.mjs
const B = process.env.BASE;
// Required, never a fallback: a test that defaults to a fixed port will happily assert
// against whatever else answers on it, and a green number then belongs to a stranger. The harness
// always sets BASE to the server it booted, so a missing BASE means this file was run by hand
// without one - say so and stop rather than guess.
if (!B) { console.error('tests/mobile-api.test.mjs needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
const step = (m) => console.log('· ' + m);
const MOCK = process.env.SOUQ_TEST_SMS_MOCK || '';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const call = async (p, m = 'GET', b, tok) => {
  const headers = {};
  if (b !== undefined && b !== null) headers['Content-Type'] = 'application/json';
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(B + p, { method: m, headers, body: b === undefined || b === null ? undefined : JSON.stringify(b) });
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, j };
};

// sign-up now needs proof of phone ownership: ask for a code, then register with it
const codeFor = async (phone) => {
  const r = await call('/api/auth/otp/start', 'POST', { phone });
  const demo = r && (r.j?.demo_code ?? r.data?.demo_code);
  if (demo) return demo;
  // the mock provider is the only place the code exists in this suite
  const mock = process.env.SOUQ_TEST_SMS_MOCK;
  if (!mock) return null;
  const sent = await (await fetch(mock + '/sms/last?to=' + phone, { signal: AbortSignal.timeout(4000) })).json();
  const found = String(sent.text || '').match(/[0-9]{4}/);
  return found ? found[0] : null;
};
let seq = 0;
const phone = () => '0128' + String(Date.now() + (seq++)).slice(-7);
const reg = async (name) => {
  const p = phone();
  const r = await call('/api/auth/register', 'POST', { name, phone: p, pin: '482916' , code: await codeFor(p) });
  return { ...r.j, phone: p };
};
const codeOf = (text) => (String(text).match(/\d{4,6}/) || [''])[0];

const seller = await reg('بائع الموبايل'), buyer = await reg('مشتري الموبايل');
const cat = (await call('/api/meta')).j.categories[0].id;
const listing = (await call('/api/listings', 'POST', { title: 'لابتوب للاختبار', price: 9000, category_id: cat, condition: 'جيد', governorate: 'القاهرة' }, seller.token)).j.id;
const conv = (await call(`/api/listings/${listing}/chat`, 'POST', null, buyer.token)).j.conversation_id;

step('verify');
// ---------- 1) phone verification over the provider ----------
const v1 = await call('/api/me/verify/start', 'POST', null, seller.token);
ok('verify/start reports the SMS actually left', v1.j && v1.j.delivered === true, JSON.stringify(v1.j));
ok('the code has a 10 minute life', v1.j && v1.j.expires_in_seconds === 600, JSON.stringify(v1.j));
step('mock ' + MOCK);
// Asked WITHOUT a `to` filter on purpose. The mock's /sms/last?to=X answers the last message for X, so
// querying with the number we then compare against made the assertion a tautology: it read back the
// filter it had just sent. QA broke the recipient and the check still passed. Reading the provider's last
// message unfiltered is what makes the recorded recipient the thing that decides pass or fail.
const sent = MOCK ? await (await fetch(`${MOCK}/sms/last`, { signal: AbortSignal.timeout(4000) })).json() : {};
const realCode = codeOf(sent.text);
ok('the provider received a code for that number', /^\d{4}$/.test(realCode) && sent.to === seller.phone, `to=${sent.to} expected=${seller.phone} code=${realCode}`);
const wrong = await call('/api/me/verify/confirm', 'POST', { code: realCode === '1234' ? '9999' : '1234' }, seller.token);
ok('a wrong code is refused', wrong.s === 400, wrong.s);
const good = await call('/api/me/verify/confirm', 'POST', { code: realCode }, seller.token);
ok('the code from the SMS verifies the account', good.s === 200 && good.j.verified === true, JSON.stringify(good.j));
const again = await call('/api/me/verify/confirm', 'POST', { code: realCode }, seller.token);
ok('a used code cannot be replayed', again.s === 409, again.s);
const floodUser = await reg('طالب أكواد');
let last = 0;
for (let i = 0; i < 4; i++) last = (await call('/api/me/verify/start', 'POST', null, floodUser.token)).s;
ok('asking for codes is rate limited', last === 429, last);

step('uploads');
// ---------- 2) multipart uploads ----------
const sharp = (await import('sharp')).default;
const PNG = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#336699' } }).png().toBuffer();
const BIG = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#993333' } }).jpeg().toBuffer();
const post = async (buf, name, type, tok, query = '') => {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type }), name);
  const r = await fetch(`${B}/api/uploads${query}`, { method: 'POST', headers: tok ? { Authorization: 'Bearer ' + tok } : {}, body: fd });
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, j };
};
const up = await post(PNG, 'صورة من الموبايل.PNG', 'image/png', seller.token);
ok('multipart upload accepted', up.s === 201 && /^\/uploads\/img-[a-z0-9-]+\.webp$/.test(up.j?.files?.[0]?.url || ''), JSON.stringify(up.j));
ok('the client filename is ignored and EXIF is stripped by re-encoding', up.j?.files?.[0]?.content_type === 'image/webp', JSON.stringify(up.j));
const shrink = await post(BIG, 'IMG_0001.JPG', 'image/jpeg', seller.token);
ok('a phone-sized photo is resized to 1600px and comes back lighter', shrink.s === 201 && shrink.j.files[0].width === 1600 && shrink.j.files[0].bytes < BIG.length, JSON.stringify(shrink.j));
const chatUp = await post(PNG, 'chat.png', 'image/png', buyer.token, '?kind=chat');
ok('chat media upload goes to the private chat folder', chatUp.s === 201 && (chatUp.j?.files?.[0]?.url || '').startsWith('/chat-media/'), JSON.stringify(chatUp.j));
const html = await post(Buffer.from('<html><script>alert(1)</script></html>'), 'x.png', 'image/png', seller.token);
ok('a non-image is refused', html.s === 400, html.s);
// The cap is 10MB (a phone photo); a 3MB file is a normal photo and must go through, so the oversized
// case has to be built above the real ceiling or it stops testing anything.
const phoneUp = await post(Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]), 'photo.png', 'image/png', seller.token);
ok('a 4 MB file is no longer refused as oversized', phoneUp.s === 201, `${phoneUp.s} ${JSON.stringify(phoneUp.j).slice(0, 80)}`);
const huge = await post(Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]), 'big.png', 'image/png', seller.token);
ok('an oversized file is refused', huge.s === 413, huge.s);
ok('the refusal names the 10 MB cap', huge.j?.max_bytes === 10 * 1024 * 1024, String(huge.j?.max_bytes));
const anon = await post(PNG, 'a.png', 'image/png', null);
ok('upload needs a token', anon.s === 401, anon.s);
const jsonPost = await call('/api/uploads', 'POST', { image: 'x' }, seller.token);
ok('a JSON body is refused with 415', jsonPost.s === 415, jsonPost.s);

step('live');
// ---------- 3) live channel ----------
const openStream = async (tok, query = '') => {
  const ctrl = new AbortController();
  const r = await fetch(`${B}/api/events?token=${tok}${query}`, { signal: ctrl.signal });
  if (!r.ok) return { status: r.status, close: () => ctrl.abort(), text: async () => '' };
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  const pump = async (want, ms = 4000) => {
    const until = Date.now() + ms;
    while (Date.now() < until && !buf.includes(want)) {
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((res) => setTimeout(() => res({ value: null, done: false }), 500)),
      ]);
      if (done) break;
      if (value) buf += dec.decode(value, { stream: true });
    }
    return buf;
  };
  return { status: r.status, pump, close: () => ctrl.abort(), get text() { return buf; } };
};
const sse = await openStream(seller.token);
ok('the stream opens for a signed-in user', sse.status === 200, sse.status);
const ready = await sse.pump('event: ready');
ok('the stream greets with a ready event', ready.includes('event: ready'), ready.slice(0, 120));
const msg = await call(`/api/conversations/${conv}/messages`, 'POST', { body: 'الرسالة دي لازم توصل لحظياً' }, buyer.token);
ok('message stored', msg.s === 201, msg.s);
const live = await sse.pump('event: message');
ok('the message arrives live on the other side', live.includes('event: message') && live.includes(String(conv)), live.slice(0, 300));
sse.close();
const resumed = await openStream(seller.token, '&since=0');
const replayText = await resumed.pump('event: message');
ok('a reconnect with a cursor replays what was missed', replayText.includes('event: message'), replayText.slice(0, 200));
resumed.close();
const noAuth = await openStream('not-a-token');
ok('the stream refuses a bad token', noAuth.status === 401, noAuth.status);

step('read');
// ---------- 4) read pointer ----------
const rd = await call(`/api/conversations/${conv}/read`, 'POST', {}, seller.token);
ok('the reader marks the conversation read', rd.s === 200 && rd.j.last_message_id > 0, JSON.stringify(rd.j));
const seen = await call(`/api/conversations/${conv}/messages`, 'GET', null, buyer.token);
ok('the sender sees the other side read it', seen.j.other_last_read_id >= rd.j.last_message_id, JSON.stringify(seen.j.other_last_read_id));
ok('nothing is left unread for the reader', seen.j.unread === 0 || seen.j.unread === undefined, JSON.stringify(seen.j.unread));

step('devices');
// ---------- 5) devices ----------
const tok = 'fcm-' + 'a'.repeat(40);
const d1 = await call('/api/devices', 'POST', { platform: 'android', token: tok, app_version: '1.0.0', locale: 'ar-EG' }, seller.token);
ok('a device registers', d1.s === 201 && d1.j.id > 0, JSON.stringify(d1.j));
const d2 = await call('/api/devices', 'POST', { platform: 'android', token: tok, app_version: '1.0.1' }, seller.token);
ok('the same token updates instead of duplicating', d2.s === 201 && d2.j.id === d1.j.id, JSON.stringify(d2.j));
const list = await call('/api/devices', 'GET', null, seller.token);
ok('the list masks the token', list.j.devices.length === 1 && list.j.devices[0].token.startsWith('…'), JSON.stringify(list.j.devices));
ok('the platform is validated', (await call('/api/devices', 'POST', { platform: 'symbian', token: tok }, seller.token)).s === 400);
ok('a short token is refused', (await call('/api/devices', 'POST', { platform: 'ios', token: 'abc' }, seller.token)).s === 400);
ok('a device can be revoked', (await call(`/api/devices/${d1.j.id}`, 'DELETE', null, seller.token)).s === 200);
ok('a revoked device leaves the list', (await call('/api/devices', 'GET', null, seller.token)).j.devices.length === 0);
ok('another account cannot revoke it', (await call(`/api/devices/${d1.j.id}`, 'DELETE', null, buyer.token)).s === 404);

step('status');
// ---------- 6) what the app can rely on ----------
const st = await call('/api/mobile/status', 'GET', null, buyer.token);
ok('status reports the configured pieces', st.s === 200 && st.j.live_channel === 'sse' && st.j.sms_configured === true && st.j.push_configured === false, JSON.stringify(st.j));
// A supervisor's healthcheck has to answer while the process is alive. If the route touches the database,
// a slow or locked file makes a healthy server look dead and the supervisor restarts it in a loop.
const health = await fetch(B + '/api/health');
const healthBody = await health.json().catch(() => null);
ok('the health endpoint answers without a token', health.status === 200, String(health.status));
ok('and it reports ok with an uptime', healthBody?.ok === true && typeof healthBody?.uptime === 'number', JSON.stringify(healthBody));
// The DB-unavailable variant cannot be built here: the server refuses to boot without a writable database,
// so there is no live process to ask. What can be checked is that the handler never reaches for it.
const idxSrc = (await import('node:fs')).readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
// One line was not the handler. The body runs from the app.get line to its closing `});`, and that
// whole body is what the label promises to be free of db/fs calls.
// The handler is a one-liner today (`app.get('/api/health', (req, res) => res.json({...}));`), so the
// body is captured by matching the parens of the app.get call, not by hunting for a closing `});` line:
// the first attempt captured 11 lines and ran into the next handler, which is a different bug.
const hAt = idxSrc.indexOf("app.get('/api/health'");
const hOpen = hAt < 0 ? -1 : idxSrc.indexOf('(', hAt + 'app.get'.length);
let hClose = -1;
if (hOpen >= 0) {
  let depth = 0;
  for (let i = hOpen; i < idxSrc.length; i++) {
    if (idxSrc[i] === '(') depth++;
    else if (idxSrc[i] === ')') { depth--; if (depth === 0) { hClose = i; break; } }
  }
}
const healthHandlerSrc = hClose < 0 ? '' : idxSrc.slice(hAt, hClose + 1);
ok('the health handler does not touch the database or the disk', healthHandlerSrc.length > 20 && !/\bdb\.|\bfs\.|getSetting/.test(healthHandlerSrc), `${healthHandlerSrc.replace(/\s+/g, ' ').slice(0, 160)}`);

ok('status documents the upload contract', st.j.uploads?.endpoint === '/api/uploads' && st.j.uploads?.max_bytes === 10 * 1024 * 1024, JSON.stringify(st.j.uploads));

console.log(`${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
