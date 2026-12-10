// The feed's query paths, timed, so a regression is a number instead of a memory.
//
// Why this file exists: ANALYZE alone took page 1 from 32.7ms to 0.08ms and simultaneously made the
// no-hit search path four times slower (19ms -> 83ms), because the planner switched to walking
// idx_listings_feed and filtering. Nobody noticed for weeks. Every path the feed route can take is
// listed here with a ceiling, so the next index that helps one path and hurts another fails loudly.
//
// It builds its own copies of the seeded database and inflates them, so it never touches data/souq.db.
// Two distributions, because the mix changes which plan wins and neither is production truth:
//   uniform  every governorate the seed knows, in equal share
//   skewed   Cairo 61%, Giza 14%, Alexandria 10%, Dakahlia 7%, the rest 8%; a long-tail category mix
// The skew is an assumption, not a measurement: no real governorate split of the user base exists yet.
// Report both columns until there is one.
//
//   node scripts/feed-paths.mjs            # print the table
//   node scripts/feed-paths.mjs --budget   # same, and exit 1 if a path is over its ceiling
//
// The no-hit search ceiling is deliberate debt: `q` that matches nothing walks every active row with
// LIKE '%...%'. Full-text search is what fixes it; until then it is allowed to be slow but not slower.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROWS = Number(process.env.FEED_PATHS_ROWS || 100000);
const BUDGET = process.argv.includes('--budget');
const SOURCE = process.env.SOUQ_DB || path.join(process.cwd(), 'data/souq.db');

// Ceilings in ms, in the migrated state (migration 17: the two filtered indexes + ANALYZE).
// Each is roughly 2x the median measured on 100,000 rows, which leaves room for a slow CI box and
// still catches the class of regression that started this file.
const CEILING = {
  'feed page1': 5,
  'feed page5': 5,
  'feed count': 10,
  'governorate page1 (Cairo)': 5,
  'governorate page1 (1% governorate)': 5,
  'governorate count': 10,
  'category page1': 5,
  'category count': 5,
  // Search moved to listings_fts (one MATCH subquery per word). The debt is paid: the no-hit path went
  // from 93-97ms on 100,000 rows to 0.02-0.04ms, and the ceiling dropped from 130ms to 30ms as agreed.
  // The common-word path is the one that got slower (0.2ms when the first 20 rows happened to match,
  // now ~6.7ms flat), so it carries its own ceiling instead of hiding behind the no-hit number.
  'search, no hit': 30,
  'search, common word': 20,
  'search, rare word': 10,
};

const PATHS = {
  'feed page1': ["SELECT l.* FROM listings l WHERE l.status=? ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', 20, 0]],
  'feed page5': ["SELECT l.* FROM listings l WHERE l.status=? ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', 20, 80]],
  'feed count': ['SELECT COUNT(*) c FROM listings l WHERE l.status=?', ['active']],
  'governorate page1 (Cairo)': ["SELECT l.* FROM listings l WHERE l.status=? AND l.governorate=? ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', 'القاهرة', 20, 0]],
  'governorate page1 (1% governorate)': ["SELECT l.* FROM listings l WHERE l.status=? AND l.governorate=? ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', 'الغربية', 20, 0]],
  'governorate count': ['SELECT COUNT(*) c FROM listings l WHERE l.status=? AND l.governorate=?', ['active', 'القاهرة']],
  'category page1': ["SELECT l.* FROM listings l WHERE l.status=? AND l.category_id=? ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', 1, 20, 0]],
  'category count': ['SELECT COUNT(*) c FROM listings l WHERE l.status=? AND l.category_id=?', ['active', 1]],
  // the shape the route runs now: one FTS subquery per word, then the feed order
  'search, no hit': ["SELECT l.* FROM listings l WHERE l.status=? AND l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?) ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', '"zzzznomatch"', 20, 0]],
  'search, common word': ["SELECT l.* FROM listings l WHERE l.status=? AND l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?) ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', '"هيونداي"', 20, 0]],
  'search, rare word': ["SELECT l.* FROM listings l WHERE l.status=? AND l.id IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ?) ORDER BY l.featured DESC, l.created_at DESC LIMIT ? OFFSET ?", ['active', '"ايفون"', 20, 0]],
};

// Migration 17, applied to the benchmark copy so the numbers describe the code as it ships.
const MIGRATION_17 = [
  "CREATE INDEX IF NOT EXISTS idx_listings_gov_feed ON listings(governorate, featured DESC, created_at DESC) WHERE status='active'",
  "CREATE INDEX IF NOT EXISTS idx_listings_cat_feed ON listings(category_id, featured DESC, created_at DESC) WHERE status='active'",
  'ANALYZE',
];

const GOV_MIX = [
  ['القاهرة', 0.61], ['الجيزة', 0.14], ['الإسكندرية', 0.10], ['الدقهلية', 0.07],
  ['أسيوط', 0.03], ['المنيا', 0.02], ['سوهاج', 0.02], ['الغربية', 0.01],
];
const CAT_MIX = [[1, .22], [2, .16], [3, .14], [4, .10], [5, .08], [6, .07], [7, .05], [8, .05], [9, .04], [10, .03], [11, .02], [12, .02], [13, .02]];

function build(distribution) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-feedpaths-'));
  const file = path.join(dir, 'bench.db');
  fs.copyFileSync(SOURCE, file);
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  const seedRows = db.prepare('SELECT COUNT(*) c FROM listings').get().c;
  const seed = db.prepare('SELECT title, description, price, city FROM listings').all();
  const users = db.prepare('SELECT id FROM users').all().map((r) => r.id);
  const govs = db.prepare("SELECT DISTINCT governorate g FROM listings WHERE governorate<>''").all().map((r) => r.g);
  const cats = db.prepare('SELECT DISTINCT category_id c FROM listings').all().map((r) => r.c);
  let s = 987654321;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const pick = (mix) => { let acc = 0; const r = rnd(); for (const [v, p] of mix) { acc += p; if (r < acc) return v; } return mix[mix.length - 1][0]; };
  const ins = db.prepare(`INSERT INTO listings (title, description, price, category_id, user_id, governorate, city, status, featured, views, created_at, attrs, negotiable, condition)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (let i = 0; i < Math.max(0, ROWS - seedRows); i++) {
      const r = seed[i % seed.length];
      const gov = distribution === 'uniform' ? govs[i % govs.length] : pick(GOV_MIX);
      const cat = distribution === 'uniform' ? cats[i % cats.length] : pick(CAT_MIX);
      ins.run(`${r.title} ${i}`, r.description || '', r.price, cat, users[i % users.length], gov, r.city || '',
        'active', rnd() < 0.02 ? 1 : 0, Math.floor(rnd() * 500),
        new Date(Date.now() - Math.floor(rnd() * 900) * 86400000).toISOString().slice(0, 19).replace('T', ' '), '{}', 0, 'used');
    }
  })();
  return { db, file, dir };
}

function measure(db) {
  const out = {};
  for (const [name, [sql, args]] of Object.entries(PATHS)) {
    const st = db.prepare(sql);
    st.all(...args);
    const t = [];
    for (let i = 0; i < 15; i++) {
      const b = process.hrtime.bigint();
      st.all(...args);
      t.push(Number(process.hrtime.bigint() - b) / 1e6);
    }
    t.sort((a, b) => a - b);
    out[name] = {
      ms: +t[7].toFixed(2),
      plan: db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map((r) => r.detail).join(' | '),
    };
  }
  return out;
}

const results = {};
for (const distribution of ['uniform', 'skewed']) {
  const { db, dir } = build(distribution);
  const asShipped = measure(db);
  for (const sql of MIGRATION_17) db.exec(sql);
  const migrated = measure(db);
  results[distribution] = { asShipped, migrated };
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const names = Object.keys(PATHS);
const head = ['path'.padEnd(38), 'uniform'.padStart(9), 'skewed'.padStart(9), '  ceiling'];
console.log(`rows per distribution: ${ROWS}   source: ${path.relative(process.cwd(), SOURCE)}`);
console.log('');
console.log('  (a) as shipped today: no statistics, no filtered-path indexes');
console.log(head.join(' | '));
for (const n of names) {
  console.log([n.padEnd(38), String(results.uniform.asShipped[n].ms + 'ms').padStart(9), String(results.skewed.asShipped[n].ms + 'ms').padStart(9)].join(' | '));
}
console.log('');
console.log('  (b) with migration 17 (idx_listings_gov_feed + idx_listings_cat_feed + ANALYZE)');
console.log(head.join(' | '));
const over = [];
for (const n of names) {
  const u = results.uniform.migrated[n].ms;
  const k = results.skewed.migrated[n].ms;
  const ceiling = CEILING[n];
  const bad = Math.max(u, k) > ceiling;
  if (bad) over.push({ n, u, k, ceiling });
  console.log([n.padEnd(38), String(u + 'ms').padStart(9), String(k + 'ms').padStart(9), String(ceiling + 'ms').padStart(9), bad ? 'OVER' : ''].join(' | '));
}
console.log('');
console.log('  plans (skewed, migrated):');
for (const n of names) console.log(`    ${n.padEnd(38)} ${results.skewed.migrated[n].plan}`);

if (over.length) {
  console.log('');
  console.log(`  ${over.length} path(s) over ceiling: ${over.map((o) => `${o.n} (${Math.max(o.u, o.k)}ms > ${o.ceiling}ms)`).join(', ')}`);
  if (BUDGET) process.exit(1);
}
