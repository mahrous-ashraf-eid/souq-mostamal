// Every ON CONFLICT target in the server must be backed by a real unique constraint.
//
// Why this exists: the sale row is written with `ON CONFLICT(listing_id) DO NOTHING`, and removing the
// UNIQUE on that column made the confirm route return a server error - the constraint is load-bearing for
// the WRITE, not only for the guarantee. SQLite refuses an ON CONFLICT clause whose columns have no unique
// index, so any migration that drops one turns a working route into a 500 at runtime, with nothing in the
// diff that looks like a route change.
//
// So the dependency is read out of the code, not written down by hand: the test scans server/ for every
// `ON CONFLICT(...)` target and checks it against a database built from this tree's migrations. Add a
// conflict target to a route and this fails until the constraint exists; drop the constraint and this
// fails before the route does.
//
// INSERT OR IGNORE / INSERT OR REPLACE are NOT covered here, and the reason matters: they do not require a
// matching constraint, they just insert. Where one of them is used to deduplicate, the constraint it
// silently relies on is a different question from this one. The two in the tree today:
//   - `INSERT OR IGNORE INTO conversations(listing_id,buyer_id,seller_id)` dedupes on
//     UNIQUE(listing_id, buyer_id) - the third column is written but not part of the key, which is the
//     intended behaviour (one conversation per buyer per listing) and is stated here so it is not a
//     surprise later.
//   - `INSERT OR IGNORE INTO media(user_id,kind,key,legacy)` dedupes on UNIQUE(key) alone, which is what
//     a media key means.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-conflict-'));
process.env.SOUQ_DATA_DIR = dir;
delete process.env.SOUQ_DB;
const { default: db } = await import(`../server/db.js?conflict=${Date.now()}`);

function sourceFiles(rel) {
  const out = [];
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.js') || e.name.endsWith('.mjs')) out.push(full);
    }
  };
  walk(path.join(ROOT, rel));
  return out;
}

// `ON CONFLICT(col, col)` and `ON CONFLICT (col)` - the columns are what has to be indexed.
function conflictTargets() {
  const found = [];
  for (const file of sourceFiles('server')) {
    const text = fs.readFileSync(file, 'utf8');
    const re = /ON\s+CONFLICT\s*\(([^)]+)\)/gi;
    let m;
    while ((m = re.exec(text))) {
      const cols = m[1].split(',').map((s) => s.trim().replace(/["'`\]]/g, '')).filter(Boolean);
      if (!cols.length || cols.some((c) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c))) continue; // skip ON CONFLICT ON CONSTRAINT style
      // A mention inside a comment is documentation, not a statement that runs. Skipped by looking at the
      // line the match starts on, because that is what tells a reader from an executor.
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      const lineText = text.slice(lineStart, m.index).trimStart();
      if (lineText.startsWith('--') || lineText.startsWith('//') || lineText.startsWith('*')) continue;
      // the table is the INSERT target earlier on the same statement; find the nearest INSERT INTO before it
      const before = text.slice(0, m.index);
      const ins = [...before.matchAll(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][A-Za-z0-9_]*)/gi)].pop();
      if (!ins) continue;
      found.push({ file: path.relative(ROOT, file), table: ins[1], cols, line: before.split('\n').length });
    }
  }
  return found;
}

// A unique index or primary key whose columns are exactly these, in any order. Read through
// pragma index_list / index_info, because an inline UNIQUE or PRIMARY KEY creates an autoindex whose
// sqlite_master.sql is NULL - the version of this check that read sqlite_master text reported four false
// misses on this tree before it was fixed.
function uniqueOn(table, cols) {
  const wanted = [...cols].sort().join(',');
  let list = [];
  try { list = db.prepare(`PRAGMA index_list(${JSON.stringify(table).replace(/"/g, '')})`).all(); } catch { return null; }
  for (const idx of list) {
    if (!idx.unique) continue;
    const names = db.prepare(`PRAGMA index_info(${JSON.stringify(idx.name).replace(/"/g, '')})`).all().map((r) => r.name).filter(Boolean).sort().join(',');
    if (names === wanted) return idx.origin === 'pk' ? 'PRIMARY KEY' : idx.name;
  }
  return null;
}

test('the scan finds the conflict targets it is supposed to police', () => {
  const targets = conflictTargets();
  // A regex that stops matching would make every assertion below vacuously true, so the count is asserted
  // as well as the outcome. Measured on this tree: 13 targets across server/.
  assert.ok(targets.length >= 12, `only ${targets.length} ON CONFLICT targets found: ${targets.map((t) => t.table + '(' + t.cols.join(',') + ')').join(' ')}`);
  const tables = new Set(targets.map((t) => t.table));
  for (const must of ['sales', 'settings', 'wa_messages', 'search_terms', 'login_otps', 'login_locks']) {
    assert.ok(tables.has(must), `the scan did not find the ON CONFLICT on ${must}, so it is not covering what its name says`);
  }
});

test('every ON CONFLICT target is backed by a unique constraint in the live schema', () => {
  const missing = [];
  for (const t of conflictTargets()) {
    if (t.table.startsWith('sqlite_')) continue; // the builtin sequence table, whose name IS its key
    if (!uniqueOn(t.table, t.cols)) missing.push(`${t.file}:${t.line} ${t.table}(${t.cols.join(',')})`);
  }
  assert.deepEqual(missing, [], 'these ON CONFLICT clauses have no unique index behind them, so they fail at runtime: ' + missing.join(' | '));
});

test('the sales row is the case that proved it: its ON CONFLICT needs the UNIQUE on (listing_id, sale_cycle)', () => {
  // Named separately so the reason survives even if the generic scan is ever narrowed. Migration 30 moved the
  // key from listing_id alone to the pair, because a reposted listing can be sold again - the conflict target
  // in the confirm route moved with it, and both have to agree or the write fails at runtime.
  assert.equal(uniqueOn('sales', ['listing_id', 'sale_cycle']), 'sqlite_autoindex_sales_1');
  const route = fs.readFileSync(path.join(ROOT, 'server/index.js'), 'utf8');
  assert.match(route, /INSERT INTO sales\([^)]*\)[\s\S]{0,400}ON CONFLICT\(listing_id, sale_cycle\) DO UPDATE/, 'the confirm route no longer writes the sale row with ON CONFLICT(listing_id, sale_cycle)');
});
