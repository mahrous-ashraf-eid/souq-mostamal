// Security hardening tests — run with: node --test tests/security-hardening.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('.gitignore keeps secrets, databases, uploads and backups out of git', () => {
  const text = read('.gitignore');
  for (const must of ['.env', 'node_modules/', '*.db', 'data/']) {
    assert.ok(text.split(/\r?\n/).some((l) => l.trim() === must), '.gitignore must contain ' + must);
  }
  assert.ok(/uploads\//.test(text), '.gitignore must cover the uploads folder');
});

test('.env.example documents the variables without carrying real values', () => {
  assert.ok(existsSync(path.join(ROOT, '.env.example')), '.env.example must exist');
  const text = read('.env.example');
  for (const name of ['PORT', 'SOUQ_DB', 'SOUQ_ADMIN_PASSWORD', 'SOUQ_SESSION_SECRET']) {
    assert.ok(text.includes(name), '.env.example must mention ' + name);
  }
  assert.ok(!/^SOUQ_(ADMIN_PASSWORD|SESSION_SECRET)=\S+/m.test(text), '.env.example must not carry real values');
});

test('the demo seed refuses to run in production (demo admin PIN 0000)', () => {
  const seed = read('server/seed.js');
  assert.match(seed, /NODE_ENV === 'production'/, 'seed must check NODE_ENV');
  assert.match(seed, /Demo data is never created in production/i);
  assert.match(seed, /SOUQ_ALLOW_DEMO/);
});

test('security headers are set on every response', () => {
  const haystack = read('server/index.js').toLowerCase();
  for (const header of ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy']) {
    assert.match(haystack, new RegExp(header), 'missing header: ' + header);
  }
});
