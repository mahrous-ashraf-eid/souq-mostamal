// The nginx upload limit in docs/security.md, checked as a config rather than read as prose.
//
// There is no nginx on the build box, so this is static verification and it is labelled that way in
// the report: it proves the block is internally consistent and agrees with the numbers the app
// enforces, and it proves nothing about how a live nginx behaves. The syntax itself was checked
// separately with crossplane (a Python nginx parser) on the same block, wrapped in events{}/http{}.
//
// What it catches: a zone used before it is defined, an error_page that points at a location that does
// not exist, a status the app can return as HTML, a burst the app gate cannot absorb, a body ceiling
// under what the app accepts, and the two directives that are only correct under a stated condition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_UPLOAD_TOTAL_BYTES, UPLOAD_MAX_BYTES } from '../server/svg.js';

const DOC = readFileSync(new URL('../docs/security.md', import.meta.url), 'utf8');
const BLOCK = (() => {
  const m = DOC.match(/```nginx\n([\s\S]*?)```/);
  assert.ok(m, 'docs/security.md has no nginx block');
  return m[1];
})();

// strip comments so a directive named in prose cannot satisfy a check
const CONF = BLOCK.split('\n').map((l) => l.replace(/#.*$/, '')).join('\n');
const directive = (name) => [...CONF.matchAll(new RegExp('^\\s*' + name + '\\s+([^;{]+)', 'gm'))].map((m) => m[1].trim());
const has = (name) => new RegExp('^\\s*' + name + '\\b', 'm').test(CONF);

test('the block is syntactically balanced', () => {
  const open = (CONF.match(/{/g) || []).length;
  const close = (CONF.match(/}/g) || []).length;
  assert.equal(open, close, `${open} opening braces, ${close} closing`);
});

test('every limit zone is defined before it is used', () => {
  const reqZones = directive('limit_req_zone').map((a) => (a.match(/zone=([^:\s]+)/) || [])[1]).filter(Boolean);
  const connZones = directive('limit_conn_zone').map((a) => (a.match(/zone=([^:\s]+)/) || [])[1]).filter(Boolean);
  assert.ok(reqZones.length, 'no limit_req_zone defined');
  assert.ok(connZones.length, 'no limit_conn_zone defined');
  for (const use of directive('limit_req')) {
    const z = (use.match(/zone=([^\s]+)/) || [])[1];
    assert.ok(reqZones.includes(z), `limit_req uses undefined zone ${z}`);
  }
  for (const use of directive('limit_conn')) {
    const z = use.split(/\s+/)[0];
    assert.ok(connZones.includes(z), `limit_conn uses undefined zone ${z}`);
  }
});

test('every status the limits can return has a JSON error_page, and the page exists', () => {
  const pages = directive('error_page');
  const mapped = pages.map((p) => Number((p.match(/^(\d{3})/) || [])[1])).filter(Boolean);
  for (const name of ['limit_req_status', 'limit_conn_status']) {
    for (const v of directive(name)) {
      assert.ok(mapped.includes(Number(v)), `${name} ${v} has no error_page, so the client gets nginx HTML`);
    }
  }
  const named = pages.map((p) => (p.match(/@([A-Za-z0-9_]+)/) || [])[1]).filter(Boolean);
  assert.ok(named.length, 'no named error_page target');
  for (const n of named) {
    const loc = new RegExp('location\\s+@' + n + '\\s*{([\\s\\S]*?)}');
    const m = CONF.match(loc);
    assert.ok(m, `error_page points at @${n}, which is not defined`);
    assert.match(m[1], /internal;/, `@${n} must be internal`);
    assert.match(m[1], /application\/json/, `@${n} must answer JSON, not HTML`);
  }
});

test('the burst the app can absorb: at least the client queue, at most the app gate', () => {
  const req = directive('limit_req')[0] || '';
  const burst = Number((req.match(/burst=(\d+)/) || [])[1]);
  assert.ok(Number.isFinite(burst), 'no burst set');
  // rate 2r/s plus burst b allows b+1 requests at once; the app gate is 16 in flight
  assert.ok(burst + 1 >= 3, `burst ${burst} cannot absorb the client's 2 concurrent uploads plus a retry`);
  assert.ok(burst + 1 <= 16, `burst ${burst} lets ${burst + 1} requests past a gate of 16 at once`);
  // and the client's own queue is 2: assert the two halves still agree
  const post = readFileSync(new URL('../web/src/pages/Post.jsx', import.meta.url), 'utf8');
  const inFlight = Number((post.match(/const UPLOAD_IN_FLIGHT = (\d+);/) || [])[1]);
  assert.ok(Number.isFinite(inFlight), 'UPLOAD_IN_FLIGHT is gone from Post.jsx');
  assert.ok(burst >= inFlight, `burst ${burst} is below the client's ${inFlight} concurrent uploads`);
});

test('the body ceiling is above what the app itself accepts', () => {
  const raw = directive('client_max_body_size')[0] || '';
  const m = raw.match(/^(\d+)([kKmM])?/);
  assert.ok(m, 'no client_max_body_size');
  const bytes = Number(m[1]) * (m[2] ? (m[2].toLowerCase() === 'm' ? 1024 * 1024 : 1024) : 1);
  assert.ok(bytes >= MAX_UPLOAD_TOTAL_BYTES, `nginx accepts ${bytes} but the app takes ${MAX_UPLOAD_TOTAL_BYTES}`);
  assert.ok(bytes >= UPLOAD_MAX_BYTES, 'nginx must accept at least one full-size photo');
});

test('the real-IP directive carries its condition, and buffering is still marked unverified', () => {
  assert.ok(has('set_real_ip_from'), 'set_real_ip_from is missing');
  assert.ok(has('real_ip_header'), 'real_ip_header is missing next to set_real_ip_from');
  // the condition is part of the config: this directive is only right behind a private-network balancer
  // the directive itself, not the comment that mentions it first
  const idx = BLOCK.search(/^set_real_ip_from/m);
  const above = BLOCK.slice(Math.max(0, idx - 900), idx);
  assert.match(above, /CDN/, 'the doc must state what breaks if a CDN with public addresses sits in front');
  // and the one directive nobody has observed running keeps its label
  const buffering = BLOCK.split('\n').find((l) => l.includes('proxy_request_buffering off')) || '';
  assert.match(buffering, /غير متحقق|unverified/, 'proxy_request_buffering off must stay labelled unverified');
  assert.doesNotMatch(CONF, /proxy_intercept_errors\s+on/, 'the app\'s own 503 body must reach the client');
});

test('limit_conn is documented as covering HTTP/1.1 only', () => {
  const idx = BLOCK.indexOf('limit_conn upl');
  const above = BLOCK.slice(Math.max(0, idx - 700), idx);
  assert.match(above, /HTTP\/1\.1/, 'the doc must say which protocol limit_conn actually governs');
  assert.match(above, /HTTP\/2/, 'the doc must say why limit_conn does nothing for h2');
});
