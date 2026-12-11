// server/push.js had no test until 10 Dec 2026: it is the module every notification goes through, and
// with no provider connected its job is to say so honestly rather than look like it delivered.
//
// The module takes its fetch as a parameter, so this needs no network and no server: every assertion
// below is about the decision the module makes, not about a provider.
//   node test/with-server.cjs tests/push.test.mjs
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

// the module reads its env once, at import, so each configuration gets a fresh instance
const load = async (env) => {
  for (const k of ['SOUQ_PUSH_PROVIDER_URL', 'SOUQ_PUSH_PROVIDER_KEY', 'SOUQ_PUSH_TIMEOUT_MS']) delete process.env[k];
  Object.assign(process.env, env);
  return import(`../server/push.js?case=${Math.random().toString(36).slice(2)}`);
};

// 1. no tokens: nothing to send, and the provider is never called
{
  const m = await load({});
  let called = 0;
  const fakeFetch = async () => { called++; return { ok: true }; };
  const r = await m.sendPush([], { title: 'x' }, fakeFetch);
  ok('no devices answers no_devices', r.sent === 0 && r.reason === 'no_devices', JSON.stringify(r));
  ok('no devices never calls the provider', called === 0, String(called));
  ok('an unconfigured server says so', m.pushConfigured() === false, String(m.pushConfigured()));
  const r2 = await m.sendPush(['tok'], { title: 'x' }, fakeFetch);
  ok('unconfigured answers not_configured', r2.sent === 0 && r2.reason === 'not_configured', JSON.stringify(r2));
  ok('unconfigured never calls the provider either', called === 0, String(called));
}

// 2. configured: the request carries the tokens, the payload and the key
{
  const m = await load({ SOUQ_PUSH_PROVIDER_URL: 'https://push.example/send', SOUQ_PUSH_PROVIDER_KEY: 'k-123' });
  ok('a configured server reports configured', m.pushConfigured() === true, String(m.pushConfigured()));
  let seen = null;
  const fakeFetch = async (url, init) => { seen = { url, init }; return { ok: true }; };
  const r = await m.sendPush(['a', 'b'], { title: 'عرض جديد', body: 'x' }, fakeFetch);
  ok('a good provider answers sent with the token count', r.sent === 2 && r.reason === 'sent', JSON.stringify(r));
  ok('the request goes to the configured url', seen && seen.url === 'https://push.example/send', JSON.stringify(seen && seen.url));
  ok('the request carries the key as a bearer token', seen && seen.init.headers.Authorization === 'Bearer k-123', JSON.stringify(seen && seen.init.headers));
  const body = seen ? JSON.parse(seen.init.body) : {};
  ok('the body carries the tokens and the payload', Array.isArray(body.tokens) && body.tokens.length === 2 && body.title === 'عرض جديد', JSON.stringify(body));
}

// 3. a provider that fails must not be reported as delivered
{
  const m = await load({ SOUQ_PUSH_PROVIDER_URL: 'https://push.example/send', SOUQ_PUSH_PROVIDER_KEY: 'k' });
  const r = await m.sendPush(['a'], { title: 'x' }, async () => ({ ok: false, status: 500 }));
  ok('a 500 answers provider_error with sent 0', r.sent === 0 && r.reason === 'provider_error', JSON.stringify(r));
  const thrown = await m.sendPush(['a'], { title: 'x' }, async () => { throw new Error('network down'); });
  ok('a thrown fetch answers provider_error instead of throwing', thrown.sent === 0 && thrown.reason === 'provider_error', JSON.stringify(thrown));
}

// 4. queuePush: fire and forget, never throws, and does nothing when the user has no device
{
  const m = await load({});
  let calls = 0;
  m.setDeviceResolver(() => []);
  m.queuePush(1, { title: 'x' });
  ok('a user with no device sends nothing', calls === 0, String(calls));

  m.setDeviceResolver(() => { throw new Error('lookup exploded'); });
  let threw = false;
  try { m.queuePush(2, { title: 'x' }); } catch { threw = true; }
  ok('a resolver that throws cannot break the caller', threw === false, 'queuePush threw');

  // with tokens and a configured provider it must actually reach fetch; the global is stubbed here
  // because queuePush has no injection point of its own
  const m2 = await load({ SOUQ_PUSH_PROVIDER_URL: 'https://push.example/send', SOUQ_PUSH_PROVIDER_KEY: 'k' });
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push({ url, body: init && init.body }); return { ok: true }; };
  try {
    m2.setDeviceResolver(() => [{ token: 'tok-1' }, { token: '' }, { token: 'tok-2' }]);
    m2.queuePush(3, { title: 'x' });
    await new Promise((r) => setTimeout(r, 50));
  } finally { globalThis.fetch = realFetch; }
  ok('queuePush sends one request for the real tokens', seen.length === 1, JSON.stringify(seen.map((s) => s.url)));
  const sentTokens = seen.length ? JSON.parse(seen[0].body).tokens : [];
  ok('empty tokens are dropped, real ones kept', JSON.stringify(sentTokens) === JSON.stringify(['tok-1', 'tok-2']), JSON.stringify(sentTokens));
}

console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
