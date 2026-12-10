// The publish form's error table, driven by the responses the server actually sends.
//
// Post.jsx used to answer every failure of POST /api/listings with one toast — «حصل خطأ أثناء النشر» —
// while the server was naming the field, the wait or the suspension. This checks the mapping for each
// shape in server/index.js: the field list, the attrs detail, the image refusal, the rate limit, the
// suspension, the four symbolic-price answers, the storage quota, and a response nobody has written yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { translatePostError, waitText, FIELD_STEP } from '../web/src/post-errors.js';
import { noResponseError } from '../web/src/net-error.js';

const keys = (r) => r.items.map((i) => i.field);

test('invalid fields: one message per field, a summary, and the step each field lives on', () => {
  const r = translatePostError(400, { error: 'invalid fields', fields: ['title', 'price', 'governorate'] });
  assert.equal(r.kind, 'fields');
  assert.deepEqual(keys(r), ['title', 'price', 'governorate']);
  assert.deepEqual(r.items.map((i) => i.step), [2, 2, 3]);
  assert.equal(r.banner.key, 'post.err.summary');
  assert.equal(r.banner.vars.n, 3);
  // one field is not «1 حقول»
  assert.equal(translatePostError(400, { error: 'invalid fields', fields: ['price'] }).banner.key, 'post.err.summary1');
});

test('a field the table does not know still names itself', () => {
  const r = translatePostError(400, { error: 'invalid fields', fields: ['warranty_years'] });
  assert.equal(r.items[0].key, 'post.err.f.other');
  assert.equal(r.items[0].vars.field, 'warranty_years');
  assert.equal(r.items[0].step, 2);
});

test('invalid attrs carries the detail and points at the attrs block', () => {
  const r = translatePostError(400, { error: 'invalid attrs', detail: 'سنة الصنع لازم رقم' });
  assert.equal(r.kind, 'attrs');
  assert.equal(r.items[0].field, 'attrs');
  assert.equal(r.items[0].vars.detail, 'سنة الصنع لازم رقم');
});

test('an image refusal names the image limit in megabytes', () => {
  const r = translatePostError(413, { error: 'file too large', max_bytes: 5 * 1024 * 1024 });
  assert.equal(r.kind, 'image');
  assert.equal(r.items[0].field, 'images');
  assert.equal(r.items[0].vars.max, 5);
  assert.equal(translatePostError(400, { error: 'invalid image' }).items[0].step, 1);
});

test('a full storage quota says how full, in megabytes', () => {
  const r = translatePostError(413, { error: 'storage quota reached', used_bytes: 200 * 1024 * 1024, limit_bytes: 200 * 1024 * 1024 });
  assert.equal(r.kind, 'quota');
  assert.deepEqual(r.banner.vars, { used: 200, limit: 200 });
});

test('rate limited says how long to wait, without the server notes', () => {
  const hour = translatePostError(429, { error: 'rate limited', retry: 'ساعة واحدة' });
  assert.equal(hour.kind, 'rate');
  assert.equal(hour.banner.key, 'post.err.rate');
  assert.equal(hour.banner.vars.retry, 'ساعة');
  assert.deepEqual(hour.items, []);
  // «10 دقايق (رفع صور)» is log text: the person waiting reads «10 دقايق»
  assert.equal(translatePostError(429, { error: 'rate limited', retry: '10 دقايق (رفع صور)' }).banner.vars.retry, '10 دقايق');
  assert.equal(waitText('استنى دقيقة وجرّب تاني'), 'دقيقة');
  assert.equal(waitText('3 ساعات'), '3 ساعات');
  assert.equal(waitText(''), 'شوية');
});

test('a suspension says until when, and a permanent ban says so', () => {
  const suspended = translatePostError(403, { error: 'publishing suspended', until: '2026-12-20 10:00:00' });
  assert.equal(suspended.banner.key, 'post.err.blocked');
  assert.equal(suspended.banner.vars.until, '2026-12-20 10:00:00');
  assert.equal(translatePostError(403, { error: 'publishing disabled' }).banner.key, 'post.err.blockedForever');
  assert.equal(translatePostError(403, { error: 'publishing suspended' }).banner.key, 'post.err.blockedForever');
});

test('the four symbolic-price answers each land on the price field', () => {
  const verify = translatePostError(403, { error: 'verify your phone before posting a symbolic-price listing', field: 'verified' });
  assert.equal(verify.banner.key, 'post.err.verify');
  assert.deepEqual(keys(verify), ['verified']);
  const tooNew = translatePostError(403, { error: 'this account is too new for a symbolic-price listing', days_left: 2 });
  assert.equal(tooNew.banner.vars.days, '2');
  const cap = translatePostError(429, { error: 'symbolic listing limit reached', cap: 3 });
  assert.equal(cap.banner.vars.cap, '3');
  assert.deepEqual(keys(cap), ['donate_price']);
  const high = translatePostError(400, { error: 'symbolic price is too high', max: 100, median: 4800 });
  assert.equal(high.banner.key, 'post.err.symbolic');
  assert.equal(high.banner.vars.max, '100');
  assert.equal(high.banner.vars.median, '4,800');
  assert.deepEqual(keys(high), ['donate_price']);
});

test('a response nobody has written yet still says what it said', () => {
  const r = translatePostError(500, { error: 'database is locked' });
  assert.equal(r.kind, 'unknown');
  assert.equal(r.banner.key, 'post.err.generic');
  assert.match(r.banner.vars.detail, /database is locked/);
  // and a body that is not even JSON does not throw
  assert.equal(translatePostError(502, null).banner.key, 'post.err.generic');
});

test('every documented answer maps to a specific message, none to the general one', () => {
  const shapes = [
    [400, { error: 'invalid fields', fields: ['title'] }],
    [400, { error: 'invalid attrs', detail: 'x' }],
    [400, { error: 'invalid image' }],
    [413, { error: 'file too large', max_bytes: 1 }],
    [413, { error: 'storage quota reached', used_bytes: 1, limit_bytes: 2 }],
    [429, { error: 'rate limited', retry: 'دقيقة' }],
    [403, { error: 'publishing suspended', until: 'x' }],
    [403, { error: 'publishing disabled' }],
    [400, { error: 'symbolic price is too high', max: 1, median: 2 }],
  ];
  for (const [status, body] of shapes) {
    const r = translatePostError(status, body);
    assert.notEqual(r.banner.key, 'post.err.generic', `${body.error} fell through to the general message`);
    assert.ok(r.banner.key.startsWith('post.err.'), body.error);
  }
});

test('every field code the server can send has a step', () => {
  // the codes come from validateListingBody in server/index.js
  for (const f of ['title', 'price', 'category', 'condition', 'governorate', 'listing_type', 'donate_price', 'rent_period', 'rent_min', 'rent_max', 'rent_deposit']) {
    assert.ok(FIELD_STEP[f] >= 1 && FIELD_STEP[f] <= 3, `${f} has no step`);
  }
});

// The three answers the upload door added, rendered through the same table and the same Arabic strings
// the form uses. The strings are read out of i18n.jsx as source because node cannot import a .jsx file;
// this proves the mapping and the words, not that a component paints them. The HEIC branch is the one
// with a browser proof (tests/post-upload.mjs).
import fs from 'node:fs';

const i18nSrc = fs.readFileSync(new URL('../web/src/i18n.jsx', import.meta.url), 'utf8');
const stringsFor = (key) => [...i18nSrc.matchAll(new RegExp("'" + key.replace(/\./g, '\\.') + "':\\s*'([^']*)'", 'g'))].map((m) => m[1]);
// Substitution has to work the way t() works: `%<name>` for each var name, nothing else. This helper
// used to replace `%n` with `vars.n ?? vars.max ?? vars.retry`, which meant it fed the right number to
// a string that the component could not substitute — the test passed while the screen said "%n".
const render = (r) => {
  const item = r.items[0] || r.banner;
  const [str] = stringsFor(item.key);
  return renderStr(String(str || ''), item.vars);
};

test('request too large: the whole-request ceiling, with its number', () => {
  const r = translatePostError(413, { error: 'request too large', max_total_bytes: 12 * 1024 * 1024, max_bytes: 10 * 1024 * 1024 });
  assert.equal(r.kind, 'image');
  assert.equal(r.items[0].key, 'post.err.requestTotal');
  const text = render(r);
  assert.match(text, /12/, text);
  assert.ok(text.length > 20, text);
});

test('too many files: names the per-request count the server applied', () => {
  const r = translatePostError(400, { error: 'too many files', max_files: 2 });
  assert.equal(r.items[0].key, 'post.err.tooMany');
  assert.match(render(r), /2/);
});

test('queue full: a wait the seller can act on, not a bare status', () => {
  const r = translatePostError(503, { error: 'queue_full', retry_after: 30 });
  assert.equal(r.items[0].key, 'post.err.busy');
  const text = render(r);
  assert.match(text, /30/, text);
  assert.ok(text.length > 20, text);
});

test('and both language tables carry the three keys', () => {
  for (const k of ['post.err.requestTotal', 'post.err.tooMany', 'post.err.busy']) {
    const found = stringsFor(k);
    assert.equal(found.length, 2, k + ' should exist in Arabic and English');
    assert.ok(found.every((t) => t.length > 20), k);
  }
});

// A request that produced no HTTP response is two different situations, and the seller is told two
// different things. The server answers 503 queue_full and then destroys the socket, so the browser sees
// a network error for the busy path; a real disconnection looks identical at the XHR level. The only
// signal that separates them is navigator.onLine, so that is what the classifier reads.
test('no response + network gone: the seller is told offline, not "server busy"', () => {
  const err = noResponseError(false);
  assert.equal(err.offline, true);
  assert.equal(err.data, undefined, 'an offline failure must not carry a server code');
  const tr = translatePostError(err.status, err.data, { offline: err.offline });
  assert.equal(tr.kind, 'offline');
  assert.equal(tr.banner.key, 'post.err.offline');
  assert.equal(tr.items[0].key, 'post.err.offline');
});

test('no response + network up: a destroyed socket is the busy path with a retry', () => {
  const err = noResponseError(true);
  assert.notEqual(err.offline, true);
  assert.deepEqual(err.data, { error: 'queue_full', retry_after: 30 });
  const tr = translatePostError(err.status, err.data, { offline: !!err.offline });
  assert.equal(tr.kind, 'rate');
  assert.equal(tr.banner.key, 'post.err.busy');
  assert.equal(tr.banner.vars.retry, '30');
});

// The bug this guards: uploadImage() assigned xhr.onerror twice, and the second assignment replaced the
// first. The mapping existed, ran in review, and never executed. Counting assignments is the only thing
// that catches a dead handler, because the dead one still looks correct in the source.
test('uploadImage assigns xhr.onerror exactly once, and that one handler classifies the failure', () => {
  const src = readFileSync(new URL('../web/src/api.js', import.meta.url), 'utf8');
  // only the upload function: api()'s own fetch catch sets e.offline and is not this path
  const body = src.slice(src.indexOf('export function uploadImage'));
  const assigned = body.split('\n').filter((l) => /^\s*xhr\.onerror\s*=/.test(l));
  assert.equal(assigned.length, 1, `xhr.onerror is assigned ${assigned.length} times; the last one wins and the rest are dead`);
  assert.match(assigned[0], /noResponseError\(/, 'the surviving handler must classify offline vs busy');
  assert.doesNotMatch(body, /offline = true/, 'offline must come from navigator.onLine, not from the error event');
});

// The sentence is assembled from two files: the mapping decides which vars go in, the string decides
// what the placeholder is called. t() replaces `%<name>`, so a string written with `%n` and vars named
// {retry} renders the literal placeholder text to the seller. That happened to three live messages,
// which is why this checks the rendered result rather than the key or the vars on their own.
const STRINGS = (() => {
  const src = readFileSync(new URL('../web/src/i18n.jsx', import.meta.url), 'utf8');
  const out = {};
  for (const m of src.matchAll(/'(post\.err\.[a-zA-Z0-9.]+|pf\.[a-zA-Z0-9]+)': '((?:[^'\\]|\\.)*)'/g)) {
    (out[m[1]] = out[m[1]] || []).push(m[2]);
  }
  return out;
})();
const renderStr = (str, vars) => {
  let out = str;
  for (const [k, v] of Object.entries(vars || {})) out = out.split('%' + k).join(String(v));
  return out;
};

test('every limit message renders its number in both languages, with no placeholder left', () => {
  const bodies = [
    { body: { error: 'queue_full', retry_after: 30 }, want: '30' },
    { body: { error: 'too many files', max_files: 2 }, want: '2' },
    { body: { error: 'request too large', max_total_bytes: 12 * 1024 * 1024 }, want: '12' },
    { body: { error: 'invalid image', max_bytes: 10 * 1024 * 1024 }, want: '10' },
    { body: { error: 'invalid fields', fields: ['title', 'price'] }, want: '2' },
  ];
  for (const { body, want } of bodies) {
    const tr = translatePostError(400, body);
    const used = [tr.banner, ...tr.items].filter(Boolean);
    for (const u of used) {
      const strs = STRINGS[u.key] || [];
      assert.ok(strs.length >= 2, `${u.key} is missing from i18n.jsx`);
      for (const str of strs) {
        const out = renderStr(str, u.vars);
        assert.doesNotMatch(out, /%[a-zA-Z]/, `${u.key} renders a raw placeholder: ${out}`);
        // the count belongs on the banner; a per-field message is about that field
        if (u === tr.banner) assert.ok(out.includes(want), `${u.key} should carry ${want}: ${out}`);
      }
    }
  }
});

test('the profile picture limit is read out of the constant, not restated in the copy', () => {
  for (const key of ['pf.photoHint', 'pf.badSize']) {
    const strs = STRINGS[key] || [];
    assert.equal(strs.length, 2, `${key} should exist in both languages`);
    for (const str of strs) assert.match(str, /%max/, `${key} must take its number from MAX_AVATAR_BYTES: ${str}`);
  }
});
