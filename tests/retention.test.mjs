// Retention: the windows come from config, a deleted account is hidden at once and removed later,
// and the moderation record outlives the account it is about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations } from '../server/migrations.js';
import { retentionConfig, softDeleteUser, softDeleteListing, purge, DELETED_USER_LABEL } from '../server/retention.js';

const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

function db() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-ret-'));
  const d = new Database(path.join(dir, 'r.db'));
  d.pragma('foreign_keys = ON');
  // The shape the migrations produce, without the whole app.
  d.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin TEXT NOT NULL, is_admin INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, name_ar TEXT NOT NULL, icon TEXT NOT NULL, sort INTEGER DEFAULT 0);
    CREATE TABLE listings (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price REAL NOT NULL, negotiable INTEGER DEFAULT 1, category_id INTEGER NOT NULL REFERENCES categories(id), condition TEXT NOT NULL DEFAULT 'جيد', governorate TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', featured INTEGER DEFAULT 0, views INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, family TEXT NOT NULL, device_id TEXT, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, rotated_at INTEGER, revoked_at INTEGER, replaced_by TEXT, reused_at INTEGER);
    CREATE TABLE reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, listing_id INTEGER, reported_user_id INTEGER, reason TEXT NOT NULL, details TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')), resolved_at TEXT);
    CREATE TABLE violations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, listing_id INTEGER, kind TEXT NOT NULL, admin_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER, detail TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, body TEXT);
    CREATE TABLE conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id INTEGER, buyer_id INTEGER, seller_id INTEGER);
    INSERT INTO users (id,name,phone,pin) VALUES (1,'أحمد','01000000001','x'),(2,'منى','01000000002','x');
    INSERT INTO categories (id,slug,name_ar,icon) VALUES (1,'c','تصنيف','📦');
    INSERT INTO listings (id,user_id,title,price,category_id,status) VALUES (1,1,'تليفون',3000,1,'active'),(2,2,'لابتوب',12000,1,'active');
    INSERT INTO sessions (token,user_id) VALUES ('s1',1),('s2',2);
    INSERT INTO refresh_tokens (id,user_id,family,token_hash,created_at,expires_at) VALUES ('t1',1,'f1','h1',1,2),('t2',2,'f2','h2',1,2);
  `);
  runMigrations(d, { check: false });
  return d;
}

test('the retention windows come from config, with defaults', () => {
  const before = { ...process.env };
  delete process.env.SOUQ_RETENTION_USER_GRACE_DAYS;
  assert.equal(retentionConfig().userGraceDays, 30);
  assert.equal(retentionConfig().hiddenListingDays, 30);
  assert.equal(retentionConfig().moderationDays, 365);
  assert.equal(retentionConfig().auditDays, 365);
  process.env.SOUQ_RETENTION_USER_GRACE_DAYS = '7';
  process.env.SOUQ_RETENTION_AUDIT_DAYS = '90';
  assert.equal(retentionConfig().userGraceDays, 7);
  assert.equal(retentionConfig().auditDays, 90);
  // a nonsense value falls back instead of becoming a zero-day window
  process.env.SOUQ_RETENTION_USER_GRACE_DAYS = 'abc';
  assert.equal(retentionConfig().userGraceDays, 30);
  process.env = before;
});

test('a deleted account disappears at once, is anonymised, and keeps its rows for the grace window', () => {
  const d = db();
  const now = Date.now();
  const r = softDeleteUser(d, 1, { now });
  assert.equal(r.ok, true);
  assert.equal(r.listings_hidden, 1);
  assert.equal(r.sessions_ended, 1);
  assert.equal(r.tokens_revoked, 1);
  assert.equal(r.purge_after, iso(now + 30 * DAY));

  const u = d.prepare('SELECT name, phone, deleted_at FROM users WHERE id=1').get();
  assert.equal(u.name, DELETED_USER_LABEL);
  assert.ok(u.phone.startsWith('deleted:1:'), 'the phone number must not stay on a deleted account');
  assert.ok(u.deleted_at);
  // the listing row is still there and out of the feed, so the grace window can be undone.
  // Migration 13 renamed the soft-deleted state from 'hidden' to 'deleted': 'hidden' now means
  // "held back by moderation or the owner", 'deleted' means "soft-deleted, waiting for purge".
  const l = d.prepare('SELECT status, deleted_at FROM listings WHERE id=1').get();
  assert.equal(l.status, 'deleted');
  assert.ok(l.deleted_at);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=1').get().n, 0);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM refresh_tokens WHERE user_id=1 AND revoked_at IS NULL').get().n, 0);
  // deleting twice is refused, not applied twice
  assert.equal(softDeleteUser(d, 1, { now }).ok, false);
});

test('purge removes an account only after its grace window and leaves a recent one alone', () => {
  const d = db();
  const now = Date.now();
  softDeleteUser(d, 1, { now: now - 40 * DAY });
  softDeleteUser(d, 2, { now: now - 2 * DAY });

  const r = purge(d, { now });
  assert.equal(r.users, 1);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(d.prepare('SELECT id FROM users').get().id, 2);
  // the deleted account's listings went with it
  assert.equal(d.prepare('SELECT COUNT(*) n FROM listings WHERE user_id=1').get().n, 0);
});

test('a hidden listing is removed after its window and a recent one is kept', () => {
  const d = db();
  const now = Date.now();
  softDeleteListing(d, 1, { now: now - 45 * DAY });
  softDeleteListing(d, 2, { now: now - 3 * DAY });
  const r = purge(d, { now });
  assert.equal(r.listings, 1);
  assert.deepEqual(d.prepare('SELECT id FROM listings').all().map((x) => x.id), [2]);
});

test('the moderation record outlives the account, then goes at its own window', () => {
  const d = db();
  const now = Date.now();
  d.prepare("INSERT INTO violations (user_id,kind,created_at) VALUES (1,'spam',?)").run(iso(now - 400 * DAY));
  d.prepare("INSERT INTO violations (user_id,kind,created_at) VALUES (1,'spam',?)").run(iso(now - 10 * DAY));
  d.prepare("INSERT INTO audit_log (admin_id,action,created_at) VALUES (1,'ban',?)").run(iso(now - 400 * DAY));
  d.prepare("INSERT INTO audit_log (admin_id,action,created_at) VALUES (1,'ban',?)").run(iso(now - 10 * DAY));
  d.prepare("INSERT INTO reports (reporter_id,reason,created_at) VALUES (2,'rude',?)").run(iso(now - 400 * DAY));

  // the account itself is long gone
  softDeleteUser(d, 1, { now: now - 60 * DAY });
  const r = purge(d, { now });
  assert.equal(r.users, 1);
  assert.equal(r.violations, 1, 'only the year-old violation goes');
  assert.equal(r.audit_log, 1);
  assert.equal(r.reports, 1);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM violations').get().n, 1);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM audit_log').get().n, 1);
});

test('every window is configurable without touching the schema', () => {
  const d = db();
  const now = Date.now();
  process.env.SOUQ_RETENTION_USER_GRACE_DAYS = '0';
  softDeleteUser(d, 1, { now: now - 1000 });
  const r = purge(d, { now });
  assert.equal(r.users, 1, 'a zero-day window removes the account on the next purge');
  delete process.env.SOUQ_RETENTION_USER_GRACE_DAYS;
});
