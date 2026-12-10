// Structural check of the live database against what the code expects.
//
// `CREATE TABLE IF NOT EXISTS` never complains about a table that exists in an older shape, so a
// database can be missing a foreign key, an index, or a whole table and every request still looks
// fine until the day a user is deleted and their rows stay behind. This check turns that silence
// into a startup failure (structure) or a logged warning (data).

// Tables the code writes to. A missing one is a hard error: the app cannot work without it.
import { MONEY_COLUMNS, MINOR_PER_EGP } from './money.js';

export const REQUIRED_TABLES = [
  'users', 'sessions', 'categories', 'listings', 'offers', 'conversations', 'messages',
  'reports', 'saved_searches', 'settings', 'blocks', 'notifications', 'price_history',
  'listing_views', 'search_terms', 'wanted_posts', 'rent_requests', 'audit_log', 'violations',
  'devices', 'refresh_tokens', 'login_otps', 'login_locks', 'favorites', 'listing_images', 'ratings',
  'message_sends', 'message_alerts', 'wa_messages',
  // migration 21: the staging table the search triggers fold text through, so no stored trigger nests
  // a REPLACE inside a REPLACE. It holds nothing at rest; a row in it after a write is a leaked row.
  'listings_search',
  // migration 24: the payment order and the receipt log. Not knowing about them means a database missing
  // them passes the startup check and fails at the first webhook, which is the worst moment to find out.
  'payment_intents', 'payment_events',
  // migration 25: the sale record. A database missing it boots fine and fails on the first dashboard
  // request, which is a worse time to find out than startup.
  'sales',
];

// table -> column -> the table it must point at. These were the five tables with no foreign key.
export const REQUIRED_FKS = {
  devices: { user_id: 'users' },
  violations: { user_id: 'users', listing_id: 'listings', admin_id: 'users' },
  blocks: { blocker_id: 'users', blocked_id: 'users' },
  refresh_tokens: { user_id: 'users' },
  audit_log: { admin_id: 'users' },
};

export const REQUIRED_INDEXES = [
  'idx_reports_status', 'idx_reports_listing', 'idx_audit_admin', 'idx_audit_created',
  'idx_price_history_listing', 'idx_saved_searches_user', 'idx_wanted_status', 'idx_wanted_user',
  'idx_listings_status_created', 'idx_offers_buyer', 'idx_messages_conversation',
  'idx_devices_user_token', 'idx_devices_user', 'idx_violations_user', 'idx_refresh_user',
  'idx_refresh_family', 'idx_message_sends_at', 'idx_wa_messages_phone',
  // migration 13: the feed index, the per-listing image position, and the place and media links
  'idx_listings_feed', 'idx_listing_images_pos', 'idx_media_user', 'idx_cities_gov', 'idx_listings_place',
  'idx_media_message', 'idx_media_conversation', 'idx_messages_body',
  // migration 17: the filtered feed paths, whose indexes carry the ORDER BY so the filter leaves no sort
  'idx_listings_gov_feed', 'idx_listings_cat_feed',
];

// The search index's sync triggers (migration 14). A table rebuild drops triggers silently and the
// damage is invisible: the index keeps answering with rows that were deleted and missing rows that
// were added. Worth asserting even though nothing reads the index yet.
export const REQUIRED_TRIGGERS = ['listings_fts_ai', 'listings_fts_au', 'listings_fts_ad'];

function tables(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
}

function indexes(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name));
}

export function checkSchema(db, { latestVersion = null } = {}) {
  const problems = [];
  const warnings = [];
  const have = tables(db);
  const haveIdx = indexes(db);

  for (const t of REQUIRED_TABLES) if (!have.has(t)) problems.push(`table missing: ${t}`);

  for (const [table, cols] of Object.entries(REQUIRED_FKS)) {
    if (!have.has(table)) continue;
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    for (const [col, target] of Object.entries(cols)) {
      const found = fks.some((fk) => fk.from === col && fk.table === target);
      if (!found) problems.push(`foreign key missing: ${table}.${col} -> ${target}`);
    }
  }

  for (const i of REQUIRED_INDEXES) if (!haveIdx.has(i)) problems.push(`index missing: ${i}`);

  const haveTrigger = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map((r) => r.name));
  for (const t of REQUIRED_TRIGGERS) if (!haveTrigger.has(t)) problems.push(`trigger missing: ${t} (the search index will drift)`);

  // A defined index the planner refuses to use is worth nothing. With an empty sqlite_stat1 the planner
  // guessed off idx_listings_feed and the feed page took 32.7ms instead of 0.08ms on 100,000 listings;
  // the index check above passed the whole time because the index existed. Below the row threshold the
  // table is small enough that the choice cannot matter, so a fresh or demo database is not a failure.
  const STATS_ROW_THRESHOLD = 1000;
  if (have.has('listings')) {
    const listings = db.prepare('SELECT COUNT(*) c FROM listings').get().c;
    const stats = have.has('sqlite_stat1') ? db.prepare('SELECT COUNT(*) c FROM sqlite_stat1').get().c : 0;
    if (listings >= STATS_ROW_THRESHOLD && stats === 0) {
      problems.push(`no query-planner statistics: sqlite_stat1 is empty with ${listings} listings (run ANALYZE, migration 17 does it); without them the feed falls off idx_listings_feed`);
    }
  }

  // Money has two columns per value while the routes are being moved over: the old pound column and its
  // integer twin. The twin is the one that will remain, so a table that lost it is a structural problem.
  const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const { table, column, minor } of MONEY_COLUMNS) {
    if (!have.has(table)) continue;
    const cols = columns(table);
    if (!cols.has(column)) continue; // an older shape without this column yet: migration 11 adds it
    if (!cols.has(minor)) problems.push(`money column without its minor twin: ${table}.${minor}`);
  }

  if (latestVersion != null) {
    const v = db.pragma('user_version', { simple: true });
    if (v !== latestVersion) problems.push(`user_version is ${v}, expected ${latestVersion}`);
  }

  // Data problems are reported, not fatal: a legacy database may already hold orphan rows, and
  // crashing on startup would hide the app from its users. They are logged so they get cleaned.
  try {
    const orphans = db.prepare('PRAGMA foreign_key_check').all();
    if (orphans.length) warnings.push(`${orphans.length} orphan row(s) violate a foreign key`);
  } catch { /* older SQLite without the pragma */ }
  const countIf = (sql, label) => {
    try {
      const row = db.prepare(sql).get();
      if (row && row.n) warnings.push(`${row.n} ${label}`);
    } catch { /* column absent in this database shape: nothing to count */ }
  };
  countIf('SELECT COUNT(*) AS n FROM listings WHERE price < 0', 'listing(s) with a negative price');
  countIf('SELECT COUNT(*) AS n FROM offers WHERE amount < 0', 'offer(s) with a negative amount');
  countIf('SELECT COUNT(*) AS n FROM rent_requests WHERE total < 0', 'rent request(s) with a negative total');
  countIf('SELECT COUNT(*) AS n FROM price_history WHERE price < 0', 'price history row(s) with a negative price');
  countIf('SELECT COUNT(*) AS n FROM wanted_posts WHERE max_budget < 0', 'wanted post(s) with a negative budget');
  countIf('SELECT COUNT(*) AS n FROM listings WHERE rent_deposit < 0', 'listing(s) with a negative deposit');

  // While both money columns exist they must agree. A row where they do not means something wrote one
  // of them directly: the trigger was dropped, or a route bypassed it.
  //
  // The first check here is the one that can actually fail for a bad input. The old check recomputed
  // ROUND(column * 100) and compared it to the twin that the trigger had filled with that same formula,
  // so it was comparing a value to itself: a database holding rent_deposit = 250.004 passed with
  // `ok: true, warnings: []`. What the trigger cannot make true is that the pounds column holds a whole
  // number of piastres, so that is what is asserted, and a violation is a problem rather than a warning:
  // a money column holding a fraction is corruption, not a note.
  for (const { table, column, minor } of MONEY_COLUMNS) {
    if (!have.has(table)) continue;
    const cols = columns(table);
    if (!cols.has(column) || !cols.has(minor)) continue;
    try {
      // ABS(... - ROUND(...)) > 1e-6, the same rule as money.js isWholePaisa: a plain <> between a float
      // product and its round would call 0.1 * 100 (10.000000000000002) a fraction, and CAST would hide a
      // real fraction like 250.004 * 100 = 25000.4 by truncating it to the same 25000 ROUND gives.
      const fractional = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IS NOT NULL AND ABS(${column} * ${MINOR_PER_EGP} - ROUND(${column} * ${MINOR_PER_EGP})) > 1e-6`).get();
      if (fractional && fractional.n > 0) problems.push(`${table}.${column} holds ${fractional.n} value(s) that are not a whole number of piastres`);
      const drift = db.prepare(`SELECT 1 AS n FROM ${table} WHERE ${column} IS NOT NULL AND (${minor} IS NULL OR ${minor} <> CAST(ROUND(${column} * ${MINOR_PER_EGP}) AS INTEGER)) LIMIT 1`).get();
      if (drift) warnings.push(`${table}.${minor} disagrees with ${table}.${column} on at least one row`);
    } catch { /* column absent in this shape */ }
  }

  return { ok: problems.length === 0, problems, warnings };
}
