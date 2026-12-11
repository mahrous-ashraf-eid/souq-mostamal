// The message budget must survive a restart: the counters are rows, not process memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MIGRATIONS } from '../server/migrations.js';
import { createDbSpendStore } from '../server/spend-store.js';
import { createBudget } from '../server/messaging.js';

// migration 7 on a bare database: it is the one that owns these two tables, so the store is tested
// against exactly what the migration creates (the whole chain is covered by tests/migrations.test.mjs)
const freshDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-spend-'));
  const db = new Database(path.join(dir, 'souq.db'));
  MIGRATIONS.find((m) => m.version === 7).up(db);
  return { db, dir };
};

const HOUR = 3600 * 1000;

test('the counters are rebuilt from the database, not from memory', () => {
  const { db } = freshDb();
  const now = Date.now();
  const first = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  first.record('20100000001');
  first.record('20100000002');
  first.record('20100000001');           // the same person again
  const before = first.snapshot();
  assert.equal(before.count, 3);
  assert.equal(before.people, 2);
  assert.equal(before.spend, 3);

  // "restart": a brand new store and a brand new budget on the same database
  const second = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  const after = second.snapshot();
  assert.deepEqual(after, before);
});

test('a cap reached before the restart is still reached after it', () => {
  const { db } = freshDb();
  const now = Date.now();
  const one = createBudget({ dailyCapEgp: 2, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  one.record('20100000001');
  one.record('20100000002');
  assert.equal(one.canSend().ok, false);
  assert.equal(one.canSend().reason, 'daily_spend_cap');

  const two = createBudget({ dailyCapEgp: 2, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  assert.equal(two.canSend().ok, false);
  assert.equal(two.canSend().reason, 'daily_spend_cap');
});

test('an alert that already fired does not fire again after a restart', () => {
  const { db } = freshDb();
  const now = Date.now();
  const one = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  for (let i = 0; i < 5; i++) one.record('2010000000' + i);
  assert.deepEqual(one.alerts().map((a) => a.key), ['spend_50']);

  const two = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store: createDbSpendStore(db) });
  two.record('20100000009');              // still 60%: the 50% alert must not come back
  assert.deepEqual(two.alerts().map((a) => a.key), ['spend_50']);
  two.record('20100000008');
  two.record('20100000007');
  assert.deepEqual(two.alerts().map((a) => a.key), ['spend_50', 'spend_80']);
});

test('sends older than the window stop counting', () => {
  const { db } = freshDb();
  const now = Date.now();
  const store = createDbSpendStore(db);
  store.record({ to: '20100000001', channel: 'whatsapp', cost: 1, at: now - 25 * HOUR });
  store.record({ to: '20100000002', channel: 'whatsapp', cost: 1, at: now - 2 * HOUR });
  const b = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store });
  assert.equal(b.snapshot().count, 1);
  assert.equal(b.snapshot().spend, 1);
});

test('pruning drops the old rows and keeps the window intact', () => {
  const { db } = freshDb();
  const now = Date.now();
  const store = createDbSpendStore(db);
  store.record({ to: '20100000001', channel: 'whatsapp', cost: 1, at: now - 30 * HOUR });
  store.record({ to: '20100000002', channel: 'whatsapp', cost: 1, at: now });
  store.prune(now - 24 * HOUR);
  assert.equal(store.window(now - 24 * HOUR).length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM message_sends').get().c, 1);
});

test('the admin view reads the same numbers the budget writes', async () => {
  const { db } = freshDb();
  const now = Date.now();
  const store = createDbSpendStore(db);
  const b = createBudget({ dailyCapEgp: 10, costPerMessageEgp: 1, limit24h: 250, now: () => now, store });
  b.record('20100000001');
  const readBack = createDbSpendStore(db).window(now - 24 * HOUR);
  assert.equal(readBack.length, 1);
  assert.equal(readBack[0].to, '20100000001');
});
