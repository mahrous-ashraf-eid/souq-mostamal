// Numbered, forward-only schema migrations.
//
// Why this file exists: the schema used to be a pile of `CREATE TABLE IF NOT EXISTS` statements
// spread over db.js and index.js, with `ALTER TABLE ... ADD COLUMN` wrapped in try/catch. That works
// once and then lies: there is no record of what shape the database is in, no way to know whether a
// given database has the column or the foreign key, and no safe path to change an existing table.
//
// Rules kept here:
//  - migrations are numbered and run in order, once each, tracked in `PRAGMA user_version`;
//  - every migration runs inside one transaction, so a failure leaves the database where it was;
//  - migrations are forward only. There are no downs; a mistake is fixed by the next number.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkSchema } from './schema-check.js';
import { MINOR_PER_EGP } from './money.js';

// Where the files live, resolved the same way db.js resolves them: same root, same SOUQ_DATA_DIR
// override, so a migration and the running app always look at the same folders. This is duplicated
// rather than imported because db.js imports this file, and a cycle would hand one of them an
// undefined value at load time. If the layout in db.js changes, this has to change with it.
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function dataDir() {
  return process.env.SOUQ_DATA_DIR ? path.resolve(process.env.SOUQ_DATA_DIR) : path.join(REPO_ROOT, 'data');
}
// media.key is the path the app stores: '/uploads/<name>' for a listing image, 'chat-media/<name>' (or
// '/chat-media/<name>') for a chat file. Anything else, or any key that tries to climb out of its
// folder, resolves to nothing and is reported rather than read.
function fileForKey(key) {
  const k = String(key || '');
  const bare = k.replace(/^\/+/, '');
  const dir = k.startsWith('/uploads/') || bare.startsWith('uploads/') ? 'uploads'
    : bare.startsWith('chat-media/') ? 'chat-media' : null;
  if (!dir) return null;
  const name = bare.slice(dir.length + 1);
  if (!name || name !== path.basename(name)) return null;
  return path.join(dataDir(), dir, name);
}
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// SQLite cannot add a foreign key to an existing table, so the five tables that were missing one are
// rebuilt: create <name>_new with the full definition, copy the rows, drop the old table, rename.
// `PRAGMA foreign_keys` cannot be changed inside a transaction, so it is switched off around the
// whole migration and switched back on afterwards.
function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function hasColumn(db, table, column) {
  if (!hasTable(db, table)) return false;
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function tableSql(db, table) {
  return db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table)?.sql || null;
}

// Copy the columns both tables have. An older database may not have every column the current one does,
// and a migration that names a column the old table never had fails with "no such column" instead of
// upgrading the database it was written for. Columns the old table lacks keep the new table's default.
function copyColumns(db, table, target, wanted, expressions = {}) {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const cols = wanted.filter((c) => have.has(c));
  const values = cols.map((c) => expressions[c] || c);
  return `INSERT INTO ${target} (${cols.join(',')}) SELECT ${values.join(',')} FROM ${table};`;
}

function rebuild(db, sql) {
  // Foreign keys are already switched off by runMigrations for the whole migration: the pragma is a
  // no-op inside a transaction, and leaving enforcement on makes DROP TABLE cascade into child rows.
  db.exec(sql);
}


// Rebuild a table keeping every column it currently has, adding CHECK constraints.
//
// The tables that hold money (listings.price, offers.amount) gained columns over time through
// ALTER TABLE ADD COLUMN, so a hand-written CREATE TABLE would silently drop them. This reads the
// live shape (columns, types, NOT NULL, defaults, primary key, foreign keys, indexes), builds the
// same table with the extra CHECKs, copies every row, and verifies the row count did not change.
// Rebuild a table keeping exactly what it already is.
//
// The first version of this helper rebuilt the table from `PRAGMA table_info`, which looks safe and is
// not. A table-level UNIQUE constraint lives in the CREATE TABLE text and shows up in table_info only
// as an auto-index with no SQL, so a rebuild silently removed it and duplicate rows became legal. CHECK
// constraints had the same problem: anything the caller did not pass again was dropped, and a column
// added later by ALTER TABLE was rebuilt with the type PRAGMA reports rather than the one it was given.
//
// This version edits the original CREATE TABLE statement instead: it takes the text SQLite stored, adds
// the new CHECK constraints before the closing paren, and creates the copy under a new name. Every
// column, default, collation, foreign key, unique constraint and existing CHECK survives because none of
// them is re-typed by hand. A CHECK that is already there is not added twice, so rebuilding a table that
// a previous migration already rebuilt leaves it as it was.
/**
 * @param {*} db
 * @param {string} table
 * @param {{ checks?: any[], log?: (m: string) => void }} [opts]
 */
function rebuildPreserving(db, table, { checks = [], log = () => {} } = {}) {
  const sql = tableSql(db, table);
  if (!sql) return false;
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open < 0 || close < open) throw new Error(`${table}: cannot read the stored table definition`);
  const body = sql.slice(open + 1, close);
  const suffix = sql.slice(close + 1); // STRICT / WITHOUT ROWID, kept exactly as written

  const already = body.replace(/\s+/g, ' ').toLowerCase();
  const added = checks
    .filter((c) => !already.includes(c.replace(/\s+/g, ' ').toLowerCase()))
    .map((c) => `, CHECK (${c})`)
    .join('');
  const newTable = `${table}__new`;

  const before = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  // The SET of unique indexes, not the count: a rebuild that loses UNIQUE(a) and gains UNIQUE(b) has the
  // same number and a different schema, and since ON CONFLICT needs its index at prepare time a lost
  // constraint becomes a runtime error on the first call. Columns are compared per index because a
  // re-created index can get a different auto-name.
  const uniqueKey = (name) => {
    const cols = db.prepare(`PRAGMA index_info(${JSON.stringify(name).replace(/"/g, '')})`).all().map((r) => r.name).filter(Boolean).sort().join(',');
    return cols;
  };
  const uniqueBefore = db.prepare(`PRAGMA index_list(${table})`).all().filter((i) => i.unique).map((i) => uniqueKey(i.name)).sort();
  const indexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table).map((r) => r.sql);
  // Triggers belong to the table and are dropped with it. A rebuild that recreates only the indexes
  // silently removes every trigger the table had, and a trigger is where the money twin and the search
  // index are kept right: the table comes back looking identical and stops updating them.
  const triggerSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name=? AND sql IS NOT NULL").all(table).map((r) => r.sql);
  const autoIncrement = /AUTOINCREMENT/i.test(body);

  db.exec(`CREATE TABLE ${newTable} (${body}${added})${suffix}`);
  const newCols = new Set(db.prepare(`PRAGMA table_info(${newTable})`).all().map((c) => c.name));
  const oldCols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  // Copy the intersection: an older database may not have every column the current one has.
  const copy = oldCols.filter((c) => newCols.has(c));
  db.exec(`INSERT INTO ${newTable} (${copy.join(',')}) SELECT ${copy.join(',')} FROM ${table}`);
  const copied = db.prepare(`SELECT COUNT(*) AS n FROM ${newTable}`).get().n;
  if (copied !== before) throw new Error(`${table}: copied ${copied} of ${before} rows`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${newTable} RENAME TO ${table}`);
  for (const statement of indexSql) db.exec(statement);
  for (const statement of triggerSql) db.exec(statement);

  const uniqueAfter = db.prepare(`PRAGMA index_list(${table})`).all().filter((i) => i.unique).map((i) => uniqueKey(i.name)).sort();
  const lost = uniqueBefore.filter((k) => !uniqueAfter.includes(k));
  if (lost.length) throw new Error(`${table}: rebuild lost a unique constraint on (${lost.join(' | ')}) - it had (${uniqueBefore.join(' | ')}) and now has (${uniqueAfter.join(' | ')})`);
  if (autoIncrement) {
    // A rebuilt AUTOINCREMENT table must not hand out an id that was already used and deleted.
    const seq = db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get(table)?.seq ?? 0;
    const max = db.prepare(`SELECT COALESCE(MAX(rowid),0) AS n FROM ${table}`).get().n;
    if (seq < max) db.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET seq=excluded.seq').run(table, max);
  }
  log(`${table}: rebuilt, ${before} rows kept`);
  return true;
}

// The columns that db.js used to add with ALTER TABLE ... in a try/catch. Kept as data so a database
// from any older snapshot can be brought to the same shape, and so the next person can see what the
// schema actually is without reading three hundred lines of CREATE TABLE.
export const COLUMNS_OUTSIDE_MIGRATIONS = [
  ['listings', 'risky', 'INTEGER DEFAULT 0'],
  ['listings', 'listing_type', "TEXT NOT NULL DEFAULT 'sale'"],
  ['listings', 'rent_period', 'TEXT'],
  ['listings', 'rent_min', 'INTEGER'],
  ['listings', 'rent_max', 'INTEGER'],
  ['listings', 'rent_deposit', 'INTEGER'],
  ['listings', 'attrs', "TEXT NOT NULL DEFAULT '{}'"],
  ['listings', 'stale_notified', 'INTEGER DEFAULT 0'],
  ['users', 'last_seen', 'TEXT'],
  ['users', 'hide_activity', 'INTEGER DEFAULT 0'],
  ['users', 'verified', 'INTEGER DEFAULT 0'],
  ['users', 'avatar', "TEXT DEFAULT ''"],
  ['users', 'verify_code', 'TEXT'],
  ['users', 'verify_expires', 'INTEGER'],
  ['users', 'verify_attempts', 'INTEGER DEFAULT 0'],
  ['users', 'recovery_hash', 'TEXT'],
  ['users', 'reset_hash', 'TEXT'],
  ['users', 'reset_expires', 'INTEGER'],
  ['users', 'reset_attempts', 'INTEGER DEFAULT 0'],
  ['users', 'suspended', 'INTEGER DEFAULT 0'],
  ['users', 'suspend_reason', "TEXT DEFAULT ''"],
  ['users', 'publish_banned_until', 'TEXT'],
  ['users', 'banned_permanent', 'INTEGER DEFAULT 0'],
  ['messages', 'flagged', 'INTEGER DEFAULT 0'],
  ['rent_requests', 'end_reminded', 'INTEGER DEFAULT 0'],
  ['rent_requests', 'rate', 'REAL'],
  ['rent_requests', 'note', "TEXT DEFAULT ''"],
  ['offers', 'buyer_confirmed_at', 'TEXT'],
  ['offers', 'handover', 'INTEGER DEFAULT 0'],
  ['conversations', 'symbolic_asked_at', 'TEXT'],
  ['conversations', 'symbolic_answer', "TEXT DEFAULT ''"],
  ['conversations', 'buyer_last_read_id', 'INTEGER DEFAULT 0'],
  ['conversations', 'seller_last_read_id', 'INTEGER DEFAULT 0'],
];

// The search index is two columns (title, description) since migration 18. This is the one place the
// indexed text is defined: the triggers, the rebuild and the drift check all call it, and the search
// query can import `normalizeSearchText` instead of keeping its own copy of the same rules.
//
// Tashkeel and tatweel are removed here rather than left to the tokenizer. `unicode61
// remove_diacritics 2` does not strip Arabic harakat, it splits the word on them: «مُحَمَّد» was
// indexed as four single-letter tokens, so a search for «محمد» could never match it while a search for
// «م» did (measured on both the one-column and the two-column shape). The query side already strips
// them in server/index.js `normAr`, so the two sides disagreed about what a word is.
const SEARCH_UNIFY = [
  ['\u064B', ''], ['\u064C', ''], ['\u064D', ''], ['\u064E', ''], ['\u064F', ''],
  ['\u0650', ''], ['\u0651', ''], ['\u0652', ''], ['\u0640', ''],
  ['\u0623', '\u0627'], ['\u0625', '\u0627'], ['\u0622', '\u0627'], ['\u0629', '\u0647'], ['\u0649', '\u064A'],
  ['\u0660', '0'], ['\u0661', '1'], ['\u0662', '2'], ['\u0663', '3'], ['\u0664', '4'],
  ['\u0665', '5'], ['\u0666', '6'], ['\u0667', '7'], ['\u0668', '8'], ['\u0669', '9'],
  ['\u06F0', '0'], ['\u06F1', '1'], ['\u06F2', '2'], ['\u06F3', '3'], ['\u06F4', '4'],
  ['\u06F5', '5'], ['\u06F6', '6'], ['\u06F7', '7'], ['\u06F8', '8'], ['\u06F9', '9'],
  // The two Turkish i's, added after measuring what the fold actually misses. Arabic has no case, so no
  // uppercase hole can touch an Arabic title, and fts5's trigram tokenizer folds the Latin accents by
  // itself (`ÉLÉGANT` is found by `élégant`, measured). The exception was the dotted capital I:
  // `İstanbul` indexed as `İstanbul`, and no folded query reached it. These rules make it `istanbul`.
  // This does not make the fold Unicode-complete - nothing here claims to - it closes the one class a
  // seller in this market can type. The limits are recorded in docs/search-limits.md.
  ['\u0130', 'i'], ['\u0131', 'i'],
  // The combining dot, because the two sides lowercase differently and this is where they disagreed.
  // SQLite's LOWER folds ASCII only, so it leaves `İSTANBUL` intact and the rule above turns it into
  // `istanbul`. JavaScript's toLowerCase decomposes it first, into `i` + U+0307, so the rule above never
  // fires and the query searched for `i̇stanbul` while the index held `istanbul`. Measured: the ascii
  // query hit and the seller's own uppercase title did not. Dropping the dot is what makes the two
  // lowercasings agree, and a combining dot is a diacritic either way.
  ['\u0307', ''],
];
export const SEARCH_FOLD_RULES = SEARCH_UNIFY;
// The SQL expression for one column, so a column name is the only thing that changes between the
// trigger body, the backfill and the drift check.
export function foldSearchColumn(col) {
  let e = `LOWER(${col})`;
  for (const [from, to] of SEARCH_UNIFY) e = `REPLACE(${e},'${from}','${to}')`;
  return e;
}
// The same rules in JavaScript, for the query side. Exported so a query normalizes with this list
// instead of a second copy of it.
export function normalizeSearchText(text) {
  let s = String(text == null ? '' : text).toLowerCase();
  for (const [from, to] of SEARCH_UNIFY) s = s.split(from).join(to);
  return s;
}
const FTS_TABLE_20 = "CREATE VIRTUAL TABLE IF NOT EXISTS listings_fts USING fts5(title, description, tokenize='trigram')";

const FTS_TABLE_19 = "CREATE VIRTUAL TABLE IF NOT EXISTS listings_fts USING fts5(title, description, tokenize='unicode61 remove_diacritics 2')";

// ---------- the flat search triggers, in one place ----------
// Migration 21 flattened the three triggers: the old text folded with 34 nested REPLACE calls inside the
// VALUES list of an INSERT, which was depth 37 and made the file unreadable to any SQLite build that
// allows less (Python 3.37.2 allows 26). The flattened form runs each rule as its own statement against a
// staging row, so the deepest nesting left in sqlite_master is the coalesce inside the LOWER inside the
// VALUES list.
//
// This is a module-level function rather than code inside migration 21 because migration 23 re-creates the
// same three triggers when the fold rules change. Two copies of a trigger generator is how the stored
// trigger and the rebuild start disagreeing, which is the drift the counters exist to catch.
const SEARCH_STAGE = 'listings_search';
const SEARCH_TRIGGERS = ['listings_fts_ai', 'listings_fts_au', 'listings_fts_ad'];

function installFlatSearchTriggers(db, rules) {
  const body = (idExpr, titleExpr, descExpr, dropOldIndexRow) => {
    // On UPDATE the index row for this id already exists: without removing it first the INSERT below
    // collides with the rowid that is still there, and the index keeps the old text while the listing
    // shows the new one.
    const out = [];
    if (dropOldIndexRow) out.push(`DELETE FROM listings_fts WHERE rowid = old.id;`);
    out.push(`INSERT OR REPLACE INTO ${SEARCH_STAGE}(id, title, description) VALUES (${idExpr}, LOWER(${titleExpr}), LOWER(${descExpr}));`);
    for (const [from, to] of rules) out.push(`UPDATE ${SEARCH_STAGE} SET title = replace(title, '${from}', '${to}'), description = replace(description, '${from}', '${to}') WHERE id = ${idExpr};`);
    out.push(`INSERT INTO listings_fts(rowid, title, description) SELECT id, title, description FROM ${SEARCH_STAGE} WHERE id = ${idExpr};`);
    out.push(`DELETE FROM ${SEARCH_STAGE} WHERE id = ${idExpr};`);
    return out.join('\n        ');
  };
  for (const trg of SEARCH_TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${trg}`);
  db.exec(`CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
        ${body('new.id', 'new.title', "coalesce(new.description,'')", false)}
      END`);
  db.exec(`CREATE TRIGGER listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        ${body('new.id', 'new.title', "coalesce(new.description,'')", true)}
      END`);
  db.exec(`CREATE TRIGGER listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END`);
}

// The index has to exist and be the trigram one before the triggers are created: a re-run of migration 21
// on its own (which is how the heal path is tested) can meet a table that is missing or still unicode61,
// and `CREATE VIRTUAL TABLE IF NOT EXISTS` would quietly keep the wrong one.
function ensureTrigramSearchIndex(db) {
  const live = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='listings_fts'").get();
  if (live && !/tokenize\s*=\s*'trigram'/.test(String(live.sql || ''))) db.exec('DROP TABLE listings_fts');
  db.exec(FTS_TABLE_20);
  db.exec(`CREATE TABLE IF NOT EXISTS ${SEARCH_STAGE}(id INTEGER PRIMARY KEY, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '')`);
}

// Counters first, rebuild only if they say so. A migration that rebuilds unconditionally would heal the
// very drift these counters exist to report, and would rewrite every row of a 100k table on every upgrade.
// The folded expression here is nested on purpose: it runs once, here, and is never stored in
// sqlite_master, which is the only place the nesting was ever a problem.
//
// missing_any, not just missing_active: a sold listing with no index row is exactly as invisible to search
// as an active one, and counting only active listings reported "verified: 0/0/0" over a listing that was
// missing from the index. The counter that exists to find a gap must not have a status filter that hides
// part of the gap. missing_active stays in the note because it is the one that costs a seller a sale today.
//
// `IS NOT` rather than `<>`: a NULL in the index column would make `<>` false and pass as a match. The
// columns are NOT NULL today, so this is latent rather than live, and latent is not correct.
function reindexSearch(db, rules) {
  const titleExpr = foldSearchColumn('l.title');
  const bodyExpr = foldSearchColumn("coalesce(l.description,'')");
  const counts = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid
         WHERE l.id IS NULL) AS orphaned,
      (SELECT COUNT(*) FROM listings l WHERE l.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)) AS missing_active,
      (SELECT COUNT(*) FROM listings l
         WHERE NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)) AS missing_any,
      (SELECT COUNT(*) FROM listings l JOIN listings_fts f ON f.rowid = l.id
         WHERE f.title IS NOT (${titleExpr}) OR f.description IS NOT (${bodyExpr})) AS stale
  `).get();
  const drifted = counts.orphaned + counts.missing_any + counts.stale;
  let filled = 0;
  if (drifted > 0) {
    // Rebuild through the same staging table, so the backfill and the triggers cannot disagree: the code
    // that fills the index is the code that maintains it.
    db.exec(`DELETE FROM ${SEARCH_STAGE}`);
    db.exec('DELETE FROM listings_fts');
    db.prepare(`INSERT INTO ${SEARCH_STAGE}(id, title, description) SELECT id, LOWER(title), LOWER(coalesce(description,'')) FROM listings`).run();
    for (const [from, to] of rules) db.prepare(`UPDATE ${SEARCH_STAGE} SET title = replace(title, ?, ?), description = replace(description, ?, ?)`).run(from, to, from, to);
    filled = db.prepare(`INSERT INTO listings_fts(rowid, title, description) SELECT id, title, description FROM ${SEARCH_STAGE}`).run().changes;
    db.exec(`DELETE FROM ${SEARCH_STAGE}`);
  }
  return { counts, drifted, filled };
}

// Depth, measured rather than assumed: the deepest nesting in the stored trigger text. A number in a
// comment is a claim nobody re-measures; this one is printed by whoever runs it.
function storedTriggerDepth(db) {
  const stored = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name IN ('listings_fts_ai','listings_fts_au')").all().map((r) => r.sql || '').join('\n');
  let depth = 0, maxDepth = 0;
  for (const ch of stored) { if (ch === '(') { depth += 1; if (depth > maxDepth) maxDepth = depth; } else if (ch === ')') depth -= 1; }
  return maxDepth;
}

/** @type {Array<{ version: number, name: string, up: (db: any) => any }>} */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline',
    // Every database that existed before this file already had all of its tables, created by
    // db.js/index.js. This migration only records that fact so later numbers have a floor.
    up() {},
  },
  {
    version: 2,
    name: 'indexes-on-hot-paths',
    up(db) {
      const idx = [
        // moderation queue: open reports newest first
        'CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at)',
        'CREATE INDEX IF NOT EXISTS idx_reports_listing ON reports(listing_id)',
        // admin audit: "what did this admin do" and "what happened today"
        'CREATE INDEX IF NOT EXISTS idx_audit_admin ON audit_log(admin_id, created_at)',
        'CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at)',
        // price history is always read per listing, newest first
        'CREATE INDEX IF NOT EXISTS idx_price_history_listing ON price_history(listing_id, changed_at)',
        'CREATE INDEX IF NOT EXISTS idx_saved_searches_user ON saved_searches(user_id, created_at)',
        'CREATE INDEX IF NOT EXISTS idx_wanted_status ON wanted_posts(status, created_at)',
        'CREATE INDEX IF NOT EXISTS idx_wanted_user ON wanted_posts(user_id)',
        // the main feed: WHERE status='active' ORDER BY created_at DESC
        'CREATE INDEX IF NOT EXISTS idx_listings_status_created ON listings(status, created_at DESC)',
        // a listing's offers, and a buyer's own offers
        'CREATE INDEX IF NOT EXISTS idx_offers_buyer ON offers(buyer_id, created_at)',
        // chat: unread counts and the conversation list
        'CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id)',
      ];
      // A database can legitimately be missing a table this build does not use (a trimmed test
      // database, a partial restore), and a table can be missing a column this build adds later. Skip
      // those instead of failing the whole migration; the structural check afterwards reports the
      // missing table separately.
      const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
      for (const sql of idx) {
        const table = /ON\s+([a-z_]+)\s*\(/i.exec(sql)?.[1];
        if (table && !present.has(table)) continue;
        const columns = (/ON\s+[a-z_]+\s*\(([^)]*)\)/i.exec(sql)?.[1] || '').split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);
        if (table && columns.some((c) => !hasColumn(db, table, c))) continue;
        db.exec(sql);
      }
    },
  },
  {
    version: 3,
    name: 'foreign-keys-and-checks-on-orphan-tables',
    up(db) {
      if (hasTable(db, 'devices')) rebuild(db, `
        CREATE TABLE devices_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          platform TEXT NOT NULL CHECK (length(platform) > 0),
          token TEXT NOT NULL CHECK (length(token) > 0),
          app_version TEXT DEFAULT '',
          locale TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now')),
          last_seen_at TEXT DEFAULT (datetime('now')),
          revoked_at TEXT
        );
        ${copyColumns(db, 'devices', 'devices_new', ['id', 'user_id', 'platform', 'token', 'app_version', 'locale', 'created_at', 'last_seen_at', 'revoked_at'], { app_version: "COALESCE(app_version,'')", locale: "COALESCE(locale,'')" })}
        DROP TABLE devices;
        ALTER TABLE devices_new RENAME TO devices;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_user_token ON devices(user_id, token);
        CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id, revoked_at);
      `);
      if (hasTable(db, 'violations')) rebuild(db, `
        CREATE TABLE violations_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          listing_id INTEGER REFERENCES listings(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (length(kind) > 0),
          admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        ${copyColumns(db, 'violations', 'violations_new', ['id', 'user_id', 'listing_id', 'kind', 'admin_id', 'created_at'])}
        DROP TABLE violations;
        ALTER TABLE violations_new RENAME TO violations;
        CREATE INDEX IF NOT EXISTS idx_violations_user ON violations(user_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_violations_listing ON violations(listing_id);
      `);
      if (hasTable(db, 'blocks')) rebuild(db, `
        CREATE TABLE blocks_new (
          blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (blocker_id, blocked_id),
          CHECK (blocker_id <> blocked_id)
        );
        ${copyColumns(db, 'blocks', 'blocks_new', ['blocker_id', 'blocked_id', 'created_at'])}
        DROP TABLE blocks;
        ALTER TABLE blocks_new RENAME TO blocks;
      `);
      if (hasTable(db, 'refresh_tokens')) rebuild(db, `
        CREATE TABLE refresh_tokens_new (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          family TEXT NOT NULL,
          device_id TEXT,
          token_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          rotated_at INTEGER,
          revoked_at INTEGER,
          replaced_by TEXT,
          reused_at INTEGER,
          CHECK (expires_at > created_at)
        );
        ${copyColumns(db, 'refresh_tokens', 'refresh_tokens_new', ['id', 'user_id', 'family', 'device_id', 'token_hash', 'created_at', 'expires_at', 'rotated_at', 'revoked_at', 'replaced_by', 'reused_at'])}
        DROP TABLE refresh_tokens;
        ALTER TABLE refresh_tokens_new RENAME TO refresh_tokens;
        CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family);
      `);
      if (hasTable(db, 'audit_log')) rebuild(db, `
        CREATE TABLE audit_log_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          action TEXT NOT NULL CHECK (length(action) > 0),
          target_type TEXT,
          target_id INTEGER,
          detail TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now'))
        );
        ${copyColumns(db, 'audit_log', 'audit_log_new', ['id', 'admin_id', 'action', 'target_type', 'target_id', 'detail', 'created_at'], { detail: "COALESCE(detail,'')" })}
        DROP TABLE audit_log;
        ALTER TABLE audit_log_new RENAME TO audit_log;
        CREATE INDEX IF NOT EXISTS idx_audit_admin ON audit_log(admin_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
      `);
    },
  },
  {
    version: 4,
    name: 'money-columns-cannot-be-negative',
    up(db) {
      // A negative price or offer amount is not a legitimate state and used to be accepted silently.
      // Both tables are rebuilt with every column preserved (see rebuildPreserving) plus a CHECK.
      rebuildPreserving(db, 'listings', { checks: ['price >= 0'] });
      rebuildPreserving(db, 'offers', { checks: ['amount >= 0', 'counter_amount IS NULL OR counter_amount >= 0'] });
    },
  },
  {
    version: 5,
    name: 'soft-delete-columns',
    up(db) {
      // Soft delete: the row stays for its retention window so a mistake can be undone and so the
      // moderation record survives, and every read path filters `deleted_at IS NULL`.
      for (const [table, column] of [
        ['users', 'deleted_at TEXT'],
        ['listings', 'deleted_at TEXT'],
      ]) {
        if (!hasTable(db, table)) continue;
        const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === 'deleted_at');
        if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
        db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_deleted ON ${table}(deleted_at)`);
      }
    },
  },
  {
    version: 6,
    name: 'moderation-record-survives-the-account',
    up(db) {
      // The retention policy keeps reports and violations for a year as a moderation record, even
      // after the account they are about is gone. That only works if deleting the account does not
      // cascade into them, so the person columns become nullable with ON DELETE SET NULL.
      // Columns are copied by intersection: an older database may not have every column yet.
      const copy = (table, target, wanted) => {
        const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
        const cols = wanted.filter((c) => have.has(c));
        return `INSERT INTO ${target} (${cols.join(',')}) SELECT ${cols.join(',')} FROM ${table};`;
      };
      if (hasTable(db, 'violations')) rebuild(db, `
        CREATE TABLE violations_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
          kind TEXT NOT NULL CHECK (length(kind) > 0),
          admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        ${copy('violations', 'violations_new', ['id', 'user_id', 'listing_id', 'kind', 'admin_id', 'created_at'])}
        DROP TABLE violations;
        ALTER TABLE violations_new RENAME TO violations;
        CREATE INDEX IF NOT EXISTS idx_violations_user ON violations(user_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_violations_listing ON violations(listing_id);
      `);
      if (hasTable(db, 'reports')) rebuild(db, `
        CREATE TABLE reports_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          listing_id INTEGER REFERENCES listings(id) ON DELETE SET NULL,
          reported_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reason TEXT NOT NULL,
          details TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          created_at TEXT DEFAULT (datetime('now')),
          resolved_at TEXT
        );
        ${copy('reports', 'reports_new', ['id', 'reporter_id', 'listing_id', 'reported_user_id', 'reason', 'details', 'status', 'created_at', 'resolved_at'])}
        DROP TABLE reports;
        ALTER TABLE reports_new RENAME TO reports;
        CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at);
        CREATE INDEX IF NOT EXISTS idx_reports_listing ON reports(listing_id);
      `);
    },
  },
  {
    version: 7,
    name: 'message-spend-counters-survive-a-restart',
    up(db) {
      // The daily spend cap and the 24h people ceiling used to live in memory, so a restart reset
      // both and a crash loop could spend without a ceiling. Every business-initiated send is now a
      // row here, and the counters are read back from the same rows on boot.
      db.exec(`
        CREATE TABLE IF NOT EXISTS message_sends (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          phone TEXT NOT NULL,
          channel TEXT NOT NULL DEFAULT 'whatsapp',
          cost REAL NOT NULL DEFAULT 0,
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_message_sends_at ON message_sends(at);
        CREATE TABLE IF NOT EXISTS message_alerts (
          key TEXT PRIMARY KEY,
          at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 8,
    name: 'whatsapp-delivery-status',
    up(db) {
      // Meta answers a send with a wamid and reports what happened to it on the webhook. Keeping that
      // here is what lets the server stop guessing: a code is only "unconfirmed" while its row says so.
      db.exec(`
        CREATE TABLE IF NOT EXISTS wa_messages (
          message_id TEXT PRIMARY KEY,
          phone TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'sent',
          error_code INTEGER,
          created_at INTEGER NOT NULL,
          status_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_wa_messages_phone ON wa_messages(phone, created_at);
      `);
    },
  },
  {
    version: 9,
    name: 'admin-two-factor',
    up(db) {
      // Admins carry a TOTP secret (RFC 6238) once they enrol. totp_last_step is the anti-replay
      // guard: a code is accepted once, so a captured code cannot be used a second time.
      if (!hasTable(db, 'users')) return;   // an empty database gets the columns when users is created
      const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
      if (!cols.has('totp_secret')) db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
      if (!cols.has('totp_enabled_at')) db.exec('ALTER TABLE users ADD COLUMN totp_enabled_at INTEGER');
      if (!cols.has('totp_last_step')) db.exec('ALTER TABLE users ADD COLUMN totp_last_step INTEGER DEFAULT 0');
    },
  },
  {
    version: 10,
    name: 'every-money-column-cannot-be-negative',
    up(db) {
      // Version 4 covered the two columns the app writes most. The rest were added later through
      // ALTER TABLE (rent_deposit) or created after it (rent_requests.total, price_history.price,
      // wanted_posts.max_budget, message_sends.cost), so a negative number was still accepted there.
      // Same rebuild: every column, default, key and index is read from the live table and kept.
      // An old database may not have every one of these columns yet, so a check is only added for a
      // column that is actually there - otherwise the CREATE would reference a column that does not exist.
      const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
      // a check is kept only when every column it names exists in this database
      const keep = (table, checks) => checks.filter(([columns]) => columns.every((c) => has(table, c))).map(([, sql]) => sql);

      rebuildPreserving(db, 'listings', {
        checks: keep('listings', [
          [['price'], 'price >= 0'],
          [['rent_deposit'], 'rent_deposit IS NULL OR rent_deposit >= 0'],
          [['rent_min'], 'rent_min IS NULL OR rent_min >= 0'],
          [['rent_max'], 'rent_max IS NULL OR rent_max >= 0'],
          [['rent_min', 'rent_max'], 'rent_min IS NULL OR rent_max IS NULL OR rent_min <= rent_max'],
        ]),
      });
      rebuildPreserving(db, 'rent_requests', { checks: keep('rent_requests', [[['total'], 'total >= 0']]) });
      rebuildPreserving(db, 'price_history', { checks: keep('price_history', [[['price'], 'price >= 0']]) });
      rebuildPreserving(db, 'wanted_posts', { checks: keep('wanted_posts', [[['max_budget'], 'max_budget IS NULL OR max_budget >= 0']]) });
      rebuildPreserving(db, 'message_sends', { checks: keep('message_sends', [[['cost'], 'cost IS NULL OR cost >= 0']]) });
    },
  },
  {
    version: 11,
    name: 'columns-moved-out-of-db-js',
    // Every column in COLUMNS_OUTSIDE_MIGRATIONS used to be added by an `ALTER TABLE ... ADD COLUMN`
    // inside a try/catch in db.js that swallowed "duplicate column". That runs on every boot, leaves no
    // record, cannot be replayed against a snapshot that predates it, and hides the day a column is
    // misspelled. Here the same list is data: a database missing a column gets it, a database that has
    // it is untouched, and the version number says the work is done. db.js no longer carries the copies.
    up(db) {
      const added = [];
      for (const [table, column, ddl] of COLUMNS_OUTSIDE_MIGRATIONS) {
        if (!hasTable(db, table) || hasColumn(db, table, column)) continue;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
        added.push(`${table}.${column}`);
      }
      // Migration 10 added a CHECK for every money column it could see. On a database built fresh by
      // db.js the three rent columns did not exist yet, so those checks were skipped there and only
      // there. Rebuilding listings when one of them has just arrived is what keeps a new database and
      // an upgraded one structurally identical instead of merely similar.
      if (added.some((c) => c.startsWith('listings.rent_'))) {
        rebuildPreserving(db, 'listings', {
          checks: [
            'price >= 0',
            'rent_deposit IS NULL OR rent_deposit >= 0',
            'rent_min IS NULL OR rent_min >= 0',
            'rent_max IS NULL OR rent_max >= 0',
            'rent_min IS NULL OR rent_max IS NULL OR rent_min <= rent_max',
          ],
        });
      }
      // The log is new in this release: the versions that ran before it existed are recorded now, with a
      // note saying so, so a database at version 12 does not end up with a log that starts at 11 and an
      // operator wondering what the first ten did.
      const record = db.prepare('INSERT OR IGNORE INTO migration_log(version,name,note) VALUES (?,?,?)');
      for (const m of MIGRATIONS) if (m.version < 11) record.run(m.version, m.name, 'backfilled: applied before the log existed');
      return added.length ? `${added.length} column(s) added` : 'no column was missing';
    },
  },
  {
    version: 12,
    name: 'money-in-minor-units-expand',
    // Step one of two in moving money from REAL pounds to integer piastres (see server/money.js).
    // Each money column gains a `<name>_minor` twin, backfilled from the value already there, and a
    // trigger keeps the twin right while the old code keeps writing the old column. Nothing is dropped
    // and no route has to change in this commit: after this migration every price has an exact integer
    // value in the database, and the routes can move to it one at a time.
    //
    // A value with a fraction of a piastre cannot be represented, so it is rounded and the rounding is
    // recorded in the migration log (which rows, by how much) instead of disappearing. That list is
    // expected to be empty; if it is not, those rows are a data decision for the owner.
    up(db) {
      // Frozen on purpose, and no longer MONEY_COLUMNS. That list is a living thing: rent_min and
      // rent_max were removed from it because they are months, not money, and that single edit changed
      // what a database built today gets at version 12 versus one built last week - two different shapes
      // both reporting user_version 12. `user_version` is supposed to identify a shape. A migration is a
      // record of what happened, not a view of what the code currently believes, so the ten entries it
      // ran with are written here and a later change is a new migration.
      const MONEY_COLUMNS_AT_12 = [
        { table: 'listings', column: 'price', minor: 'price_minor' },
        { table: 'listings', column: 'rent_min', minor: 'rent_min_minor' },
        { table: 'listings', column: 'rent_max', minor: 'rent_max_minor' },
        { table: 'listings', column: 'rent_deposit', minor: 'rent_deposit_minor' },
        { table: 'offers', column: 'amount', minor: 'amount_minor' },
        { table: 'offers', column: 'counter_amount', minor: 'counter_amount_minor' },
        { table: 'rent_requests', column: 'total', minor: 'total_minor' },
        { table: 'rent_requests', column: 'rate', minor: 'rate_minor' },
        { table: 'wanted_posts', column: 'max_budget', minor: 'max_budget_minor' },
        { table: 'price_history', column: 'price', minor: 'price_minor' },
      ];
      const subPaisa = [];
      let converted = 0;
      let worst = 0;
      for (const { table, column, minor } of MONEY_COLUMNS_AT_12) {
        if (!hasTable(db, table) || !hasColumn(db, table, column)) continue;
        if (!hasColumn(db, table, minor)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${minor} INTEGER`);
        // One statement does the conversion: better-sqlite3 cannot run another statement on the same
        // connection while an iterator is open, and a loop of single-row updates on a table with a
        // hundred thousand prices is slower for no benefit.
        const where = `${column} IS NOT NULL AND ${minor} IS NULL`;
        const sample = db.prepare(`SELECT rowid AS rid, ${column} AS value FROM ${table} WHERE ${where} AND ABS(${column} * ${MINOR_PER_EGP} - ROUND(${column} * ${MINOR_PER_EGP})) > 0.000001 LIMIT 20`).all();
        for (const row of sample) {
          const delta = Math.abs(Number(row.value) * MINOR_PER_EGP - Math.round(Number(row.value) * MINOR_PER_EGP));
          if (subPaisa.length < 50) subPaisa.push(`${table}.${column}#${row.rid}=${row.value}`);
          if (delta > worst) worst = delta;
        }
        const changed = db.prepare(`UPDATE ${table} SET ${minor} = CAST(ROUND(${column} * ${MINOR_PER_EGP}) AS INTEGER) WHERE ${where}`).run().changes;
        converted += changed;
        // The old column is still the one being written, so the twin follows it. The WHEN clause makes
        // the trigger a no-op when the two already agree, which is also what stops an UPDATE that does
        // not touch money from doing any work.
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${column}_minor_ai AFTER INSERT ON ${table}
          WHEN NEW.${minor} IS NULL AND NEW.${column} IS NOT NULL
          BEGIN UPDATE ${table} SET ${minor}=CAST(ROUND(NEW.${column} * ${MINOR_PER_EGP}) AS INTEGER) WHERE rowid=NEW.rowid; END`);
        db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_${column}_minor_au AFTER UPDATE OF ${column} ON ${table}
          WHEN NEW.${column} IS NOT NULL AND (NEW.${minor} IS NULL OR NEW.${minor} <> CAST(ROUND(NEW.${column} * ${MINOR_PER_EGP}) AS INTEGER))
          BEGIN UPDATE ${table} SET ${minor}=CAST(ROUND(NEW.${column} * ${MINOR_PER_EGP}) AS INTEGER) WHERE rowid=NEW.rowid; END`);
      }
      // A rent request's total should be its rate times its periods. The conversion must not change that
      // relationship; where it did not hold before, the count is recorded rather than fixed.
      let rentMismatch = 0;
      if (hasColumn(db, 'rent_requests', 'rate_minor') && hasColumn(db, 'rent_requests', 'total_minor')) {
        rentMismatch = db.prepare('SELECT COUNT(*) AS n FROM rent_requests WHERE rate_minor IS NOT NULL AND total_minor <> CAST(ROUND(rate_minor * periods) AS INTEGER)').get().n;
      }
      return [
        `${converted} value(s) converted`,
        subPaisa.length ? `rounded sub-paisa: ${subPaisa.join(', ')} (worst ${worst.toFixed(4)} EGP)` : 'no sub-paisa value',
        rentMismatch ? `${rentMismatch} rent total(s) do not equal rate x periods` : 'rent totals consistent',
      ].join('; ');
    },
  },
  {
    version: 13,
    name: 'marketplace-integrity-places-media-and-search-index',
    // One migration for the eight things that were missing before a real launch. They ship together
    // because six of them touch the `listings` table and a second rebuild of the same table costs more
    // than it explains. Each block is independent and can be read on its own.
    //
    //   1. governorates + cities as rows, and listings/users linked to them by id instead of a name
    //   2. a media table that says who owns each file (the avatar bug: user A could point at a file
    //      user B uploaded, because nothing recorded an owner)
    //   3. listing status becomes a closed set of eight values, tied to deleted_at and to why it is held
    //   4. expires_at, so a listing can age out instead of staying active forever
    //   5. listing_images.position becomes unique per listing
    //   6. the five redundant indexes go, and one partial index serves the feed
    //   7. listings_fts: full-text search on a normalized copy, kept in sync by triggers
    //
    // Order matters: columns first (ALTER), then the data fixes the new constraints require, then the
    // rebuild that installs the constraints, then the indexes and the search index. A constraint added
    // before its rows are fixed fails the whole migration, which is the point of doing it in one pass.
    up(db) {
      const notes = [];
      const add = (table, column, ddl) => {
        if (!hasTable(db, table) || hasColumn(db, table, column)) return;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      };

      // ---- 1. governorates and cities as data ------------------------------------------------
      db.exec(`CREATE TABLE IF NOT EXISTS governorates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name_ar TEXT NOT NULL UNIQUE,
        sort INTEGER NOT NULL DEFAULT 0
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS cities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        governorate_id INTEGER NOT NULL REFERENCES governorates(id) ON DELETE CASCADE,
        name_ar TEXT NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0,
        UNIQUE (governorate_id, name_ar)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_cities_gov ON cities(governorate_id, sort)');

      // The 27 governorates are the same list that used to live in seed.js as a JS array. Same strings,
      // so the backfill below matches every existing row exactly.
      const GOVS = [
        ['cairo', 'القاهرة'], ['giza', 'الجيزة'], ['alexandria', 'الإسكندرية'], ['qalyubia', 'القليوبية'],
        ['dakahlia', 'الدقهلية'], ['sharqia', 'الشرقية'], ['gharbia', 'الغربية'], ['monufia', 'المنوفية'],
        ['beheira', 'البحيرة'], ['kafr-el-sheikh', 'كفر الشيخ'], ['damietta', 'دمياط'], ['port-said', 'بورسعيد'],
        ['ismailia', 'الإسماعيلية'], ['suez', 'السويس'], ['fayoum', 'الفيوم'], ['beni-suef', 'بني سويف'],
        ['minya', 'المنيا'], ['assiut', 'أسيوط'], ['sohag', 'سوهاج'], ['qena', 'قنا'],
        ['luxor', 'الأقصر'], ['aswan', 'أسوان'], ['red-sea', 'البحر الأحمر'], ['matrouh', 'مطروح'],
        ['north-sinai', 'شمال سيناء'], ['south-sinai', 'جنوب سيناء'], ['new-valley', 'الوادي الجديد'],
      ];
      const insGov = db.prepare('INSERT INTO governorates(slug,name_ar,sort) VALUES (?,?,?) ON CONFLICT(slug) DO NOTHING');
      GOVS.forEach(([slug, name], i) => insGov.run(slug, name, i));

      // Starter set: each governorate's capital plus its best-known cities and markaz. This is seed data
      // for the picker, not an official list; the business team extends it. Nothing depends on a city
      // being here: a listing whose city has no row keeps its text and a null city_id.
      const CITY_SEED = {
        cairo: ['القاهرة', 'مصر الجديدة', 'المعادي', 'مدينة نصر', 'حلوان', 'وسط البلد', 'شبرا', 'عين شمس'],
        giza: ['الجيزة', 'الهرم', 'فيصل', 'الدقي', 'المهندسين', 'أوسيم', 'البدرشين', 'الصف', 'العياط', '6 أكتوبر', 'الشيخ زايد'],
        alexandria: ['الإسكندرية', 'سموحة', 'سيدي جابر', 'العجمي', 'المنتزه', 'المكس', 'برج العرب'],
        qalyubia: ['بنها', 'شبرا الخيمة', 'القناطر الخيرية', 'قليوب', 'الخانكة', 'كفر شكر', 'طوخ'],
        dakahlia: ['المنصورة', 'ميت غمر', 'طلخا', 'دكرنس', 'شربين', 'بلقاس', 'أجا', 'منية النصر'],
        sharqia: ['الزقازيق', 'بلبيس', 'العاشر من رمضان', 'أبو حماد', 'فاقوس', 'منيا القمح', 'ههيا', 'ديرب نجم'],
        gharbia: ['طنطا', 'المحلة الكبرى', 'كفر الزيات', 'زفتى', 'السنطة', 'بسيون', 'سمنود', 'قطور'],
        monufia: ['شبين الكوم', 'منوف', 'أشمون', 'الباجور', 'قويسنا', 'بركة السبع', 'تلا', 'السادات'],
        beheira: ['دمنهور', 'كفر الدوار', 'رشيد', 'إيتاي البارود', 'أبو حمص', 'إدكو', 'حوش عيسى', 'الدلنجات'],
        'kafr-el-sheikh': ['كفر الشيخ', 'دسوق', 'فوه', 'بلطيم', 'سيدي سالم', 'قلين', 'الحامول'],
        damietta: ['دمياط', 'رأس البر', 'فارسكور', 'كفر سعد', 'الزرقا', 'ميت أبو غالب'],
        'port-said': ['بورسعيد', 'بورفؤاد'],
        ismailia: ['الإسماعيلية', 'فايد', 'القنطرة شرق', 'القنطرة غرب', 'أبو صوير'],
        suez: ['السويس', 'الأربعين', 'فيصل', 'عتاقة'],
        fayoum: ['الفيوم', 'سنورس', 'إطسا', 'طامية', 'أبشواي', 'يوسف الصديق'],
        'beni-suef': ['بني سويف', 'الواسطى', 'ناصر', 'إهناسيا', 'ببا', 'سمسطا', 'الفشن'],
        minya: ['المنيا', 'ملوي', 'سمالوط', 'مطاي', 'بني مزار', 'أبو قرقاص', 'دير مواس', 'العدوة'],
        assiut: ['أسيوط', 'ديروط', 'القوصية', 'منفلوط', 'أبنوب', 'أبو تيج', 'ساحل سليم', 'البداري'],
        sohag: ['سوهاج', 'جرجا', 'طهطا', 'أخميم', 'البلينا', 'المراغة', 'ساقلته', 'جهينة'],
        qena: ['قنا', 'نجع حمادي', 'قفط', 'دشنا', 'أبو تشت', 'فرشوط', 'الوقف'],
        luxor: ['الأقصر', 'إسنا', 'أرمنت', 'الطود', 'البياضية', 'الزينية'],
        aswan: ['أسوان', 'كوم أمبو', 'إدفو', 'دراو', 'نصر النوبة'],
        'red-sea': ['الغردقة', 'سفاجا', 'القصير', 'مرسى علم', 'رأس غارب', 'الشلاتين'],
        matrouh: ['مرسى مطروح', 'العلمين', 'الضبعة', 'سيوة', 'الحمام', 'السلوم'],
        'north-sinai': ['العريش', 'بئر العبد', 'الشيخ زويد', 'رفح', 'نخل'],
        'south-sinai': ['الطور', 'شرم الشيخ', 'دهب', 'نويبع', 'سانت كاترين', 'رأس سدر', 'أبو زنيمة'],
        'new-valley': ['الخارجة', 'الداخلة', 'الفرافرة', 'باريس', 'بلاط'],
      };
      const govId = Object.fromEntries(db.prepare('SELECT slug,id FROM governorates').all().map((r) => [r.slug, r.id]));
      const insCity = db.prepare('INSERT INTO cities(governorate_id,name_ar,sort) VALUES (?,?,?) ON CONFLICT(governorate_id,name_ar) DO NOTHING');
      let cityRows = 0;
      for (const [slug, names] of Object.entries(CITY_SEED)) {
        if (!govId[slug]) continue;
        names.forEach((name, i) => { cityRows += insCity.run(govId[slug], name, i).changes; });
      }
      notes.push(`${GOVS.length} governorates, ${cityRows} cities added`);

      // The link columns. `governorate` and `city` keep their text: this is the expand half, and every
      // read path can move to the id one at a time without a flag day.
      add('listings', 'governorate_id', 'INTEGER REFERENCES governorates(id)');
      add('listings', 'city_id', 'INTEGER REFERENCES cities(id)');
      add('users', 'governorate_id', 'INTEGER REFERENCES governorates(id)');
      // A database from before listing_images existed still has to come out of this migration with the
      // shape the rest of it assumes (the unique position index below, and the media backfill).
      db.exec(`CREATE TABLE IF NOT EXISTS listing_images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        position INTEGER DEFAULT 0
      )`);
      if (hasColumn(db, 'listings', 'governorate_id')) db.exec('CREATE INDEX IF NOT EXISTS idx_listings_place ON listings(governorate_id, city_id)');
      if (hasColumn(db, 'users', 'governorate_id')) db.exec('CREATE INDEX IF NOT EXISTS idx_users_gov ON users(governorate_id)');

      // Every backfill below names a column an older shape may not have. A migration that assumes it
      // fails on the database it was written to upgrade, which is the one shape that matters.
      let linkedGov = 0;
      let linkedCity = 0;
      let orphanGov = 0;
      let orphanCity = 0;
      if (hasColumn(db, 'listings', 'governorate')) {
        linkedGov = db.prepare('UPDATE listings SET governorate_id=(SELECT id FROM governorates g WHERE g.name_ar=listings.governorate) WHERE governorate_id IS NULL').run().changes;
        orphanGov = db.prepare("SELECT COUNT(*) AS n FROM listings WHERE governorate <> '' AND governorate_id IS NULL").get().n;
        if (hasColumn(db, 'listings', 'city')) {
          linkedCity = db.prepare('UPDATE listings SET city_id=(SELECT c.id FROM cities c WHERE c.name_ar=listings.city AND c.governorate_id=listings.governorate_id) WHERE city_id IS NULL AND governorate_id IS NOT NULL').run().changes;
          orphanCity = db.prepare("SELECT COUNT(*) AS n FROM listings WHERE city <> '' AND city_id IS NULL").get().n;
        }
      }
      if (hasColumn(db, 'users', 'governorate')) {
        db.prepare('UPDATE users SET governorate_id=(SELECT id FROM governorates g WHERE g.name_ar=users.governorate) WHERE governorate_id IS NULL').run();
      }
      notes.push(`linked ${linkedGov} listing(s) and ${linkedCity} city/cities`);
      if (orphanGov) notes.push(`${orphanGov} listing(s) have a governorate name with no row`);
      if (orphanCity) notes.push(`${orphanCity} listing(s) keep a city text with no matching row`);

      // ---- 2. media ownership -----------------------------------------------------------------
      db.exec(`CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        key TEXT NOT NULL UNIQUE,
        bytes INTEGER NOT NULL DEFAULT 0,
        checksum TEXT NOT NULL DEFAULT '',
        legacy INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        CHECK (kind IN ('listing','avatar','chat','other')),
        CHECK (legacy IN (0,1))
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id, kind)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_media_legacy ON media(legacy)');
      // Files that already exist are recorded with legacy=1 and the owner we can prove from the row that
      // referenced them. They are not deleted by anything: a cleanup job may only touch legacy=0 rows.
      let legacyFiles = 0;
      if (hasColumn(db, 'listing_images', 'listing_id') && hasColumn(db, 'listings', 'user_id')) {
        legacyFiles += db.prepare(`INSERT OR IGNORE INTO media(user_id,kind,key,legacy)
          SELECT l.user_id, 'listing', '/uploads/' || li.filename, 1
          FROM listing_images li JOIN listings l ON l.id = li.listing_id`).run().changes;
      }
      if (hasColumn(db, 'users', 'avatar')) {
        legacyFiles += db.prepare(`INSERT OR IGNORE INTO media(user_id,kind,key,legacy)
          SELECT u.id, 'avatar', u.avatar, 1 FROM users u WHERE u.avatar LIKE '/uploads/%'`).run().changes;
      }
      notes.push(`${legacyFiles} existing file(s) registered as legacy`);

      // ---- 3 + 4. listing state, review reason, expiry -----------------------------------------
      add('listings', 'review_reason', 'TEXT');
      add('listings', 'expires_at', 'TEXT');

      // Fix the rows the new constraints would reject, before the constraints exist.
      // retention.js used to mark a soft-deleted listing `hidden` + deleted_at; the state that means
      // "deleted" is now `deleted`, and every such row is moved over here.
      if (hasColumn(db, 'listings', 'status') && hasColumn(db, 'listings', 'deleted_at')) {
        const movedToDeleted = db.prepare("UPDATE listings SET status='deleted' WHERE deleted_at IS NOT NULL AND status <> 'deleted'").run().changes;
        if (movedToDeleted) notes.push(`${movedToDeleted} soft-deleted listing(s) moved from hidden to deleted`);
      }
      // A listing held for review always says why. The only writer that produced `pending` was the
      // listing-type change, so that is the reason its rows get.
      if (hasColumn(db, 'listings', 'status') && hasColumn(db, 'listings', 'review_reason')) {
        const reasons = db.prepare("UPDATE listings SET review_reason='type_change' WHERE status='pending' AND review_reason IS NULL").run().changes;
        if (reasons) notes.push(`${reasons} pending listing(s) tagged type_change`);
      }

      const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
      const keep = (table, checks) => checks.filter(([cols]) => cols.every((c) => has(table, c))).map(([, sql]) => sql);
      rebuildPreserving(db, 'listings', {
        checks: keep('listings', [
          // the money checks from migration 10, re-declared: the rebuild keeps what it is given
          [['price'], 'price >= 0'],
          [['rent_deposit'], 'rent_deposit IS NULL OR rent_deposit >= 0'],
          [['rent_min'], 'rent_min IS NULL OR rent_min >= 0'],
          [['rent_max'], 'rent_max IS NULL OR rent_max >= 0'],
          [['rent_min', 'rent_max'], 'rent_min IS NULL OR rent_max IS NULL OR rent_min <= rent_max'],
          // the state machine
          [['status'], "status IN ('active','pending','sold','rented','hidden','rejected','expired','deleted')"],
          [['status', 'deleted_at'], "(status='deleted') = (deleted_at IS NOT NULL)"],
          [['status', 'review_reason'], "status <> 'pending' OR review_reason IS NOT NULL"],
          [['review_reason'], "review_reason IS NULL OR review_reason IN ('risk','type_change')"],
        ]),
        log: (m) => { notes.push(m); },
      });

      // ---- 5. one image per position -----------------------------------------------------------
      // Renumber before the unique index exists, otherwise an existing duplicate aborts the migration.
      db.exec(`UPDATE listing_images SET position = (
        SELECT COUNT(*) FROM listing_images b
        WHERE b.listing_id = listing_images.listing_id
          AND (b.position < listing_images.position OR (b.position = listing_images.position AND b.id < listing_images.id))
      )`);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_listing_images_pos ON listing_images(listing_id, position)');

      // ---- 6. indexes --------------------------------------------------------------------------
      // Each of these is a prefix of another index on the same table, so every write paid for it and no
      // plan ever chose it.
      for (const name of ['idx_listings_category', 'idx_listings_status', 'idx_messages_conv', 'idx_notif_user', 'idx_listings_deleted']) {
        db.exec(`DROP INDEX IF EXISTS ${name}`);
      }
      // The feed sorts by featured then created_at over active listings only. Without this the planner
      // builds a temporary b-tree over every active row: measured 11 ms per page at 100k listings.
      if (hasTable(db, 'listings')) {
        db.exec("CREATE INDEX IF NOT EXISTS idx_listings_feed ON listings(featured DESC, created_at DESC) WHERE status='active'");
        // Time-to-sell analytics read sold rows by sold_at; an old shape may not have the column yet.
        if (hasColumn(db, 'listings', 'sold_at')) {
          db.exec("CREATE INDEX IF NOT EXISTS idx_listings_status_sold ON listings(status, sold_at) WHERE status='sold'");
        }
      }

      // ---- 7. search: FTS5 over a normalized copy ----------------------------------------------
      // The query path used to run LIKE '%word%' over five nested REPLACE() calls on every row: 208 ms
      // per search request at 100k listings, and it gets worse linearly. FTS5 answers the same query in
      // 13 ms. The normalization is applied when the row is written, not when it is searched, because
      // the whole point is to have something indexable.
      //
      // Hamza forms, ta-marbuta/ha and alef-maqsura are unified (ايفون finds آيفون), and Arabic-Indic
      // digits become ASCII so ١٢ matches 12. Tashkeel is left to the tokenizer's remove_diacritics.
      const UNIFY = [
        ['\u0623', '\u0627'], ['\u0625', '\u0627'], ['\u0622', '\u0627'],
        ['\u0629', '\u0647'], ['\u0649', '\u064A'],
        ['\u0660', '0'], ['\u0661', '1'], ['\u0662', '2'], ['\u0663', '3'], ['\u0664', '4'],
        ['\u0665', '5'], ['\u0666', '6'], ['\u0667', '7'], ['\u0668', '8'], ['\u0669', '9'],
        ['\u06F0', '0'], ['\u06F1', '1'], ['\u06F2', '2'], ['\u06F3', '3'], ['\u06F4', '4'],
        ['\u06F5', '5'], ['\u06F6', '6'], ['\u06F7', '7'], ['\u06F8', '8'], ['\u06F9', '9'],
      ];
      const searchText = (row) => {
        let e = `LOWER(${row}.title || ' ' || COALESCE(${row}.description,''))`;
        for (const [from, to] of UNIFY) e = `REPLACE(${e},'${from}','${to}')`;
        return e;
      };
      try {
        // Superseded: migration 18 rebuilt this index as fts5(title, description) and migration 19 replaced
        // its definition again. The index in force is the one migration 19 leaves; this line only shapes a
        // database that stops at 13, and no such database ships.
        db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS listings_fts USING fts5(search_text, tokenize='unicode61 remove_diacritics 2')");
      } catch (err) {
        throw new Error(`FTS5 is not available in this SQLite build (${err.message}). The search index is part of migration 13.`);
      }
      if (!hasColumn(db, 'listings', 'title')) {
        notes.push('no listings table in this shape: search index created empty');
        return notes.join('; ');
      }
      db.prepare(`INSERT INTO listings_fts(rowid, search_text) SELECT id, ${searchText('listings')} FROM listings`).run();
      db.exec(`CREATE TRIGGER IF NOT EXISTS listings_fts_ai AFTER INSERT ON listings BEGIN
        INSERT INTO listings_fts(rowid, search_text) VALUES (new.id, ${searchText('new')});
      END`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END`);
      // Re-index on an edit. `OF title, description` keeps a price change or a status change from
      // rewriting the search row.
      db.exec(`CREATE TRIGGER IF NOT EXISTS listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
        INSERT INTO listings_fts(rowid, search_text) VALUES (new.id, ${searchText('new')});
      END`);
      const indexed = db.prepare('SELECT COUNT(*) AS n FROM listings_fts').get().n;
      notes.push(`search index built over ${indexed} listing(s)`);

      return notes.join('; ');
    },
  },
  {
    version: 14,
    name: 'media-conversation-link',
    // Chat media needs an owner. Until now a file under chat-media had no row anywhere, so the only way
    // to decide whether a caller may read it was to match the request against message text, and knowing
    // a file name was enough to read the picture. These two columns give the file a row and the row a
    // conversation, so GET /chat-media/:name becomes a membership check against one row.
    //
    // Both columns land here rather than in 13 because 13 was already applied to the tree when the hole
    // was found. ADD COLUMN with a foreign key is allowed in SQLite as long as the default is NULL and
    // the column is nullable, which is what we want anyway: a file whose message is later deleted keeps
    // its row, loses only the link, and stays for the cleanup job to find.
    up(db) {
      if (!hasTable(db, 'media')) return 'no media table in this shape';
      const added = [];
      const ensure = (column, ddl, table) => {
        if (!hasTable(db, table) || hasColumn(db, 'media', column)) return;
        db.exec(`ALTER TABLE media ADD COLUMN ${column} ${ddl}`);
        added.push(column);
      };
      ensure('message_id', 'INTEGER REFERENCES messages(id) ON DELETE SET NULL', 'messages');
      ensure('conversation_id', 'INTEGER REFERENCES conversations(id) ON DELETE SET NULL', 'conversations');
      if (hasColumn(db, 'media', 'message_id')) db.exec('CREATE INDEX IF NOT EXISTS idx_media_message ON media(message_id)');
      if (hasColumn(db, 'media', 'conversation_id')) db.exec('CREATE INDEX IF NOT EXISTS idx_media_conversation ON media(conversation_id)');
      // Finding the message that carries a chat file is a lookup of one exact path against
      // messages.body, and body had no index, so every request for a picture walked the whole table.
      // The body of a chat image message is exactly '/chat-media/<name>', so an equality index answers
      // it in one step. It stops helping the day the lookup becomes a LIKE '%...%', so keep it an
      // equality test. Once every chat file has its own media row this index is only needed by the
      // backfill, and a later migration can drop it.
      if (hasTable(db, 'messages')) db.exec('CREATE INDEX IF NOT EXISTS idx_messages_body ON messages(body)');
      return added.length ? `added media.${added.join(', media.')}` : 'already present';
    },
  },
  {
    version: 15,
    name: 'media-bytes-heal',
    // Migration 13 registered the files that already existed with INSERT OR IGNORE ... (user_id, kind,
    // key, legacy) and never named `bytes`, so every one of those rows took DEFAULT 0. The storage cap
    // adds up SUM(bytes), which means every picture that predates the media table counted as zero bytes
    // and the cap could not see it. This migration measures those rows against the files on disk.
    //
    // It is deliberately a migration and not a script: a script is a step someone has to remember, and an
    // upgraded database has to be correct on its own. What stays in the script is the judgement calls
    // (what to do about files that are not there, whether to delete anything); this fills in facts that
    // are already on disk.
    //
    // Safe on any shape and safe to run twice:
    //  - no media table (a database older than 13): nothing to do, no error;
    //  - a file that is not on this disk: left exactly as it is and counted, never guessed at;
    //  - rows that already carry a size: not touched, so a database that is already correct reports
    //    "0 rows healed" and finishes.
    up(db) {
      if (!hasTable(db, 'media') || !hasColumn(db, 'media', 'bytes')) {
        return 'no media table in this shape: 0 rows healed';
      }
      const rows = db.prepare('SELECT id, key FROM media WHERE bytes = 0').all();
      const setSize = db.prepare('UPDATE media SET bytes = ?, checksum = ? WHERE id = ?');
      let healed = 0;
      let notOnDisk = 0;
      for (const row of rows) {
        const file = fileForKey(row.key);
        let size = -1;
        try { size = file ? fs.statSync(file).size : -1; } catch { size = -1; }
        if (size < 0) { notOnDisk += 1; continue; }
        // A zero-byte file on disk is a real answer, not a failed measurement: record it and move on.
        setSize.run(size, size > 0 ? sha256File(file) : '', row.id);
        healed += 1;
      }

      // A chat file that predates the media table has no owner, and the only place its owner is written
      // down is the message that carried it: the sender uploaded it, so the sender owns it. Matched on the
      // exact path the message body holds, which is what idx_messages_body was added for.
      let linked = 0;
      if (hasTable(db, 'messages') && hasColumn(db, 'messages', 'sender_id') && hasColumn(db, 'media', 'user_id')) {
        const pathOf = "'/' || ltrim(media.key,'/')";
        const withLink = hasColumn(db, 'media', 'message_id') && hasColumn(db, 'media', 'conversation_id');
        const sql = withLink
          ? 'UPDATE media SET'
            + ' user_id = (SELECT m.sender_id FROM messages m WHERE m.body = ' + pathOf + ' ORDER BY m.id LIMIT 1),'
            + ' message_id = (SELECT m.id FROM messages m WHERE m.body = ' + pathOf + ' ORDER BY m.id LIMIT 1),'
            + ' conversation_id = (SELECT m.conversation_id FROM messages m WHERE m.body = ' + pathOf + ' ORDER BY m.id LIMIT 1)'
            + " WHERE kind = 'chat' AND (user_id IS NULL OR message_id IS NULL OR conversation_id IS NULL)"
            + ' AND EXISTS (SELECT 1 FROM messages m WHERE m.body = ' + pathOf + ')'
          : 'UPDATE media SET'
            + ' user_id = (SELECT m.sender_id FROM messages m WHERE m.body = ' + pathOf + ' ORDER BY m.id LIMIT 1)'
            + " WHERE kind = 'chat' AND user_id IS NULL"
            + ' AND EXISTS (SELECT 1 FROM messages m WHERE m.body = ' + pathOf + ')';
        linked = db.prepare(sql).run().changes;
      }

      return healed + ' row(s) healed; files_not_on_this_disk=' + notOnDisk + '; chat_media_linked=' + linked;
    },
  },
  {
    version: 16,
    name: 'report-listing-title-snapshot',
    // A report is evidence. `reports.listing_id` is ON DELETE SET NULL, so once the ad row goes the case
    // keeps its reason and loses what it was about: the admin sees «سعر غير منطقي» about nothing. The
    // title is copied onto the case when it is opened, so the row explains itself years later without
    // depending on another table. Backfill covers cases whose ad still exists; the rest cannot be
    // recovered and are left as they are rather than guessed at.
    up(db) {
      if (!hasTable(db, 'reports')) return 'no reports table in this shape: nothing to do';
      const added = !hasColumn(db, 'reports', 'listing_title');
      if (added) db.exec('ALTER TABLE reports ADD COLUMN listing_title TEXT');
      const filled = db.prepare(`UPDATE reports SET listing_title=(SELECT title FROM listings WHERE listings.id=reports.listing_id)
        WHERE listing_title IS NULL AND listing_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM listings WHERE listings.id=reports.listing_id)`).run().changes;
      return `${added ? 'added reports.listing_title' : 'column already present'}, backfilled ${filled}`;
    },
  },
  {
    version: 17,
    name: 'analyze-after-bulk-writes',
    // Query-planner statistics, not structure. With no rows in sqlite_stat1 the planner guesses, and on a
    // 100,000-row listings table it guessed its way off idx_listings_feed (the partial index on
    // (featured DESC, created_at DESC) WHERE status='active') and onto idx_listings_status plus a temp
    // B-tree: measured page 1 at 32.7ms against 0.08ms once statistics exist. Nothing looks broken when
    // they are missing, which is exactly why it went unnoticed: the index is defined, schema-check passes,
    // and every request is just slower. ANALYZE costs about 110ms per 100,000 listings and runs once per
    // schema version, so there is nothing to optimise here. If this looks like noise worth deleting, run
    // `node scripts/feed-paths.mjs` first and watch page 1 fall back to ~30ms. Bulk imports must re-run
    // ANALYZE too; server/seed.js does it after it writes the demo rows.
    up(db) {
      // The two filtered feed paths get indexes that also carry the ORDER BY, so the filter leaves the
      // sort behind: measured on 100,000 skewed rows, governorate page 14.65 -> 0.09ms, governorate count
      // 12.82 -> 1.65ms (covering), category page 9.45 -> 0.08ms. Partial on status='active' like
      // idx_listings_feed, because a sold ad never appears on these paths.
      if (hasTable(db, 'listings')) {
        db.exec("CREATE INDEX IF NOT EXISTS idx_listings_gov_feed ON listings(governorate, featured DESC, created_at DESC) WHERE status='active'");
        db.exec("CREATE INDEX IF NOT EXISTS idx_listings_cat_feed ON listings(category_id, featured DESC, created_at DESC) WHERE status='active'");
      }
      // Statistics last, so they describe the indexes that just landed.
      db.exec('ANALYZE');
      const rows = db.prepare('SELECT COUNT(*) c FROM sqlite_stat1').get().c;
      return `feed indexes ready, ANALYZE wrote ${rows} sqlite_stat1 rows`;
    },
  },
  {
    version: 18,
    name: 'search-index-two-columns',
    // The search index gets two columns instead of one, so the ranking can ask "did the word hit the
    // title or the description?" without running a LIKE over every matching row.
    //
    // Why: the relevance formula scores a title hit 3 and a description hit 1, and it computed both with
    // LIKE '%word%' per candidate row. Measured on 100,000 rows with a common word (6,976 matches): the
    // ordering cost 10.79ms of a 19.6ms request, and that cost grows with the number of matches, so it
    // gets worse as the database grows. Served from a two-column index the same ordering costs 8.45ms,
    // and the top 20 ids were identical in both measurements, so this is a pure implementation change:
    // the buyer sees the same order.
    //
    // Cost: the index is 25.0MB against 22.8MB at 100,000 listings (+9.6%), the build measured 1002ms,
    // and the whole migration runs in the runner's one transaction, so an interruption leaves the old
    // user_version, no half-built index and no orphan triggers. Nothing reads the index between the drop
    // and the recreate because both happen inside that transaction.
    up(db) {
      if (!hasTable(db, 'listings')) return 'no listings table in this shape: nothing to do';
      const UNIFY = [
        ['\u0623', '\u0627'], ['\u0625', '\u0627'], ['\u0622', '\u0627'], ['\u0629', '\u0647'], ['\u0649', '\u064A'],
        ['\u0660', '0'], ['\u0661', '1'], ['\u0662', '2'], ['\u0663', '3'], ['\u0664', '4'],
        ['\u0665', '5'], ['\u0666', '6'], ['\u0667', '7'], ['\u0668', '8'], ['\u0669', '9'],
        ['\u06F0', '0'], ['\u06F1', '1'], ['\u06F2', '2'], ['\u06F3', '3'], ['\u06F4', '4'],
        ['\u06F5', '5'], ['\u06F6', '6'], ['\u06F7', '7'], ['\u06F8', '8'], ['\u06F9', '9'],
      ];
      const fold = (col) => { let e = `LOWER(${col})`; for (const [a, b] of UNIFY) e = `REPLACE(${e},'${a}','${b}')`; return e; };
      const title = fold('title'), desc = fold("coalesce(description,'')");
      const newTitle = fold('new.title'), newDesc = fold("coalesce(new.description,'')");

      // The old triggers and the old table go first: two indexes over the same rows is the kind of thing
      // that survives a year because nobody is sure which one is live.
      db.exec('DROP TRIGGER IF EXISTS listings_fts_ai');
      db.exec('DROP TRIGGER IF EXISTS listings_fts_au');
      db.exec('DROP TRIGGER IF EXISTS listings_fts_ad');
      db.exec('DROP TABLE IF EXISTS listings_fts');
      // Superseded: migration 19 defines the indexed text in one place (SEARCH_UNIFY + foldSearchColumn) and
      // rebuilds this index with tashkeel and tatweel removed. This line is what a database that stops at 18 has.
      db.exec("CREATE VIRTUAL TABLE listings_fts USING fts5(title, description, tokenize='unicode61 remove_diacritics 2')");
      const filled = db.prepare(`INSERT INTO listings_fts(rowid, title, description)
        SELECT id, ${title}, ${desc} FROM listings`).run().changes;
      db.exec(`CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newDesc});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newDesc});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END`);
      const indexed = db.prepare('SELECT COUNT(*) n FROM listings_fts').get().n;
      return `two-column search index built over ${filled} listing(s) (${indexed} rows)`;
    },
  },
  {
    version: 19,
    name: 'search-index-tashkeel-and-integrity',
    // One definition of the indexed text, and three counters that say whether the index still matches
    // the rows it is supposed to describe.
    //
    // Migration 13 declared this index with one `search_text` column; migration 18 rebuilt it as
    // (title, description) so ranking could ask which column a word hit. This migration keeps 18's
    // shape and changes one thing: tashkeel and tatweel are removed from both columns, which the
    // tokenizer does not do. After this the index has one live definition — the one below — and the
    // older two are history that a fresh database runs through and this one replaces.
    up(db) {
      const notes = [];
      if (!hasTable(db, 'listings') || !hasColumn(db, 'listings', 'title')) {
        return 'no listings table in this shape: search index untouched';
      }
      const desc = "coalesce(description,'')";
      // Qualified, because the drift check joins listings and the index and both have a `title`.
      const title = foldSearchColumn('l.title');
      const body = foldSearchColumn("coalesce(l.description,'')");
      const plainTitle = foldSearchColumn('title');
      const plainBody = foldSearchColumn(desc);
      const newTitle = foldSearchColumn('new.title');
      const newBody = foldSearchColumn("coalesce(new.description,'')");

      // A database that never ran migration 18 still has the one-column table. `IF NOT EXISTS` would
      // keep it and every statement below would name a column that is not there, so the shape is
      // checked and the table is replaced when it is the old one.
      let columns = [];
      try { columns = db.prepare('PRAGMA table_info(listings_fts)').all().map((c) => c.name); } catch { columns = []; }
      if (columns.length && !columns.includes('title')) db.exec('DROP TABLE listings_fts');
      db.exec(FTS_TABLE_19);
      // The bodies change, and SQLite has no ALTER TRIGGER: drop and recreate, inside the migration's
      // one transaction, so no window exists where a row can be written with the old rules.
      for (const t of ['listings_fts_ai', 'listings_fts_au', 'listings_fts_ad']) db.exec(`DROP TRIGGER IF EXISTS ${t}`);
      db.exec(`CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newBody});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newBody});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END`);

      // What the triggers do, because the difference decides what the counters mean:
      //   INSERT              -> listings_fts_ai writes the row.
      //   UPDATE title/descr. -> listings_fts_au rewrites the row.
      //   DELETE (hard)       -> listings_fts_ad removes it.
      //   UPDATE status only  -> no trigger fires, and that is deliberate: the index is a filter over
      //                          `listings`, so a soft-deleted or sold listing keeps its row and the
      //                          query's status='active' is what keeps it out of results. Removing the
      //                          row here would mean a re-published listing has to be re-inserted, and a
      //                          listing that exists but cannot be found is worse than a row nobody reads.
      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid
             WHERE l.id IS NULL) AS orphaned,
          (SELECT COUNT(*) FROM listings l WHERE l.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)) AS missing_active,
          (SELECT COUNT(*) FROM listings l JOIN listings_fts f ON f.rowid = l.id
             WHERE f.title <> (${title}) OR f.description <> (${body})) AS stale
      `).get();
      const drifted = counts.orphaned + counts.missing_active + counts.stale;
      if (drifted === 0) {
        notes.push('search index verified: orphaned=0 missing_active=0 stale=0');
      } else {
        db.exec('DELETE FROM listings_fts');
        const filled = db.prepare(`INSERT INTO listings_fts(rowid, title, description)
          SELECT id, ${plainTitle}, ${plainBody} FROM listings`).run().changes;
        notes.push(`search index rebuilt over ${filled} listing(s): orphaned=${counts.orphaned} missing_active=${counts.missing_active} stale=${counts.stale}`);
      }
      return notes.join('; ');
    },
  },
  {
    version: 20,
    name: 'search-index-trigram',
    // Trigram, because unicode61 compares whole tokens and a seller's word is often inside another
    // word: a search for «بايل» returned 0 rows from the index and 8,336 from LIKE over the same
    // folded text, and «موبايل» missed every listing that writes it as «الموبايل» or «موبايلات». The
    // trigram tokenizer indexes every three-character run, so a substring is findable from the index
    // instead of from a LIKE over the table.
    //
    // The folding stays exactly where migration 19 put it: the stored text is still the output of
    // SEARCH_UNIFY, so a query is normalized the same way as before and only the matching changes.
    // What changes on the query side is the short case: a MATCH shorter than three characters returns
    // zero rows and does not raise, so a token under three characters has to be answered by LIKE.
    //
    // The conversion is a full re-tokenize, not a reindex in place, so the rebuild below is mandatory
    // the first time it runs. The index is larger than the unicode61 one it replaces.
    up(db) {
      const notes = [];
      if (!hasTable(db, 'listings') || !hasColumn(db, 'listings', 'title')) {
        return 'no listings table in this shape: search index untouched';
      }
      const desc = "coalesce(description,'')";
      const title = foldSearchColumn('l.title');
      const body = foldSearchColumn("coalesce(l.description,'')");
      const plainTitle = foldSearchColumn('title');
      const plainBody = foldSearchColumn(desc);
      const newTitle = foldSearchColumn('new.title');
      const newBody = foldSearchColumn("coalesce(new.description,'')");

      // The columns are the same two as 19, so `PRAGMA table_info` cannot tell a trigram index from a
      // unicode61 one. The tokenizer is read from the stored CREATE statement instead, and any other
      // tokenizer is replaced: keeping the old table would leave every row indexed under rules that
      // cannot match a substring, and the counters below would call it healthy because the text in it
      // is still correct.
      const live = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='listings_fts'").get();
      const declared = live ? String(live.sql || '') : '';
      if (live && !/tokenize\s*=\s*'trigram'/.test(declared)) db.exec('DROP TABLE listings_fts');
      db.exec(FTS_TABLE_20);
      // SQLite has no ALTER TRIGGER, and the bodies are unchanged from 19, but the table they write to
      // has just been replaced: drop and recreate inside the migration's one transaction.
      for (const t of ['listings_fts_ai', 'listings_fts_au', 'listings_fts_ad']) db.exec(`DROP TRIGGER IF EXISTS ${t}`);
      db.exec(`CREATE TRIGGER listings_fts_ai AFTER INSERT ON listings BEGIN
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newBody});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_au AFTER UPDATE OF title, description ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
        INSERT INTO listings_fts(rowid, title, description) VALUES (new.id, ${newTitle}, ${newBody});
      END`);
      db.exec(`CREATE TRIGGER listings_fts_ad AFTER DELETE ON listings BEGIN
        DELETE FROM listings_fts WHERE rowid = old.id;
      END`);

      // The same three counters as 19. `stale` compares the stored text, which the tokenizer does not
      // change, so a correct unicode61 table would read as healthy: what catches the conversion is
      // `missing_active`, because the replacement table starts empty.
      const counts = db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM listings_fts f LEFT JOIN listings l ON l.id = f.rowid
             WHERE l.id IS NULL) AS orphaned,
          (SELECT COUNT(*) FROM listings l WHERE l.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM listings_fts f WHERE f.rowid = l.id)) AS missing_active,
          (SELECT COUNT(*) FROM listings l JOIN listings_fts f ON f.rowid = l.id
             WHERE f.title <> (${title}) OR f.description <> (${body})) AS stale
      `).get();
      const drifted = counts.orphaned + counts.missing_active + counts.stale;
      if (drifted === 0) {
        notes.push('search index verified: orphaned=0 missing_active=0 stale=0');
      } else {
        db.exec('DELETE FROM listings_fts');
        const filled = db.prepare(`INSERT INTO listings_fts(rowid, title, description)
          SELECT id, ${plainTitle}, ${plainBody} FROM listings`).run().changes;
        notes.push(`search index rebuilt over ${filled} listing(s): orphaned=${counts.orphaned} missing_active=${counts.missing_active} stale=${counts.stale}`);
      }
      return notes.join('; ');
    },
  },

  {
    version: 21,
    name: 'search-index-flat-triggers',
    // The stored trigger text is parsed every time any connection opens this database, and the nesting
    // depth is what a SQLite build has to survive: 34 nested REPLACE calls inside the VALUES list of an
    // INSERT is depth 37, measured on the version-20 trigger text this migration drops. better-sqlite3
    // (3.53.2) allows 400, Python's sqlite3 (3.37.2) allows 26 - so the app opened the file and every
    // external tool called it corrupt ("malformed database schema (listings_fts_ai) - parser stack
    // overflow"). A backup only the app can read is not a backup.
    //
    // The same 34 rules now run as 34 separate statements against a staging table. The deepest nesting
    // left in any stored trigger is 3 - the coalesce inside the LOWER inside the VALUES list - and the
    // migration measures it below rather than asserting a number in this comment. The staging row is
    // created and deleted inside the same trigger invocation, which is why it holds nothing at rest and
    // why the delete trigger does not touch it.
    //
    // Measured ONCE, by hand, before this was written, and NOT re-checked by any test: identical output
    // on 106,220 strings; indexes built by the old and the new trigger agree exactly on 2,000 rows;
    // 0.073ms per row against 0.047 (x1.55); and after rebuilding the triggers, Python 3.37.2 opened a
    // 100,044-row copy and reported integrity_check ok. The equivalence is now a property rather than
    // this paragraph: test/fixtures/search-triggers-v20.sql keeps the old trigger text and
    // tests/fts-trigger-equivalence.test.mjs runs both over a corpus on every run. The timing numbers
    // and the 100,044-row copy are the two claims here that nothing repeats.
    up(db) {
      const notes = [];
      if (!hasTable(db, 'listings') || !hasColumn(db, 'listings', 'title')) {
        return 'no listings table in this shape: search index untouched';
      }
      ensureTrigramSearchIndex(db);
      installFlatSearchTriggers(db, SEARCH_FOLD_RULES);
      const { counts, drifted, filled } = reindexSearch(db, SEARCH_FOLD_RULES);
      const maxDepth = storedTriggerDepth(db);
      const leftover = db.prepare(`SELECT COUNT(*) AS n FROM ${SEARCH_STAGE}`).get().n;
      notes.push(drifted === 0
        ? `search index verified: orphaned=0 missing_any=0 stale=0 (triggers rewritten flat, deepest nesting ${maxDepth}, staging rows at rest ${leftover})`
        : `search index rebuilt over ${filled} listing(s): orphaned=${counts.orphaned} missing_any=${counts.missing_any} missing_active=${counts.missing_active} stale=${counts.stale} (triggers rewritten flat, deepest nesting ${maxDepth}, staging rows at rest ${leftover})`);
      return notes.join('; ');
    },
  },
  {
    version: 22,
    name: 'drop-duration-bound-minor-columns',
    // The other half of taking rent_min and rent_max off the money list. Migration 12 created
    // `rent_min_minor` and `rent_max_minor` for them and a trigger that keeps each twin equal to its
    // column times 100 - which for a duration in months means a minimum of 6 months is mirrored as 600.
    // Nothing reads either column, and that is the danger rather than the excuse: the pair agrees with
    // itself, so it looks correct, and the day someone drops the pound column the minimum becomes 600
    // months and every rent request is refused as too short.
    //
    // Migration 12 stays exactly as it ran (it now carries its own frozen copy of the list), so this
    // migration is what makes every database - built last week or built today - end at the same shape.
    // That is what `user_version` is for: 22 means no duration bound has a money twin.
    up(db) {
      if (!hasTable(db, 'listings')) return 'no listings table in this shape: nothing to drop';
      const dropped = [];
      for (const [column, minor] of [['rent_min', 'rent_min_minor'], ['rent_max', 'rent_max_minor']]) {
        if (!hasColumn(db, 'listings', column)) continue;
        for (const trg of [`listings_${column}_minor_ai`, `listings_${column}_minor_au`]) {
          const had = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='trigger' AND name=?").get(trg);
          if (had) { db.exec(`DROP TRIGGER ${trg}`); dropped.push(`trigger ${trg}`); }
        }
        if (hasColumn(db, 'listings', minor)) {
          db.exec(`ALTER TABLE listings DROP COLUMN ${minor}`);
          dropped.push(`column listings.${minor}`);
        }
      }
      return dropped.length ? `dropped ${dropped.join(', ')}` : 'no duration-bound money twin to drop';
    },
  },

  {
    version: 23,
    name: 'search-fold-turkish-i',
    // Three rules joined the fold: the dotted capital I and the dotless small i both become `i`, and the
    // combining dot above is dropped. Measured before adding them: every Arabic case folds (three alef
    // forms, taa marbuta, tashkeel, tatweel, Arabic-Indic and Persian digits), and fts5's trigram
    // tokenizer folds the Latin accents by itself, so `ÉLÉGANT` was already findable by `élégant`.
    // `İstanbul` was not findable by `istanbul`: neither the tokenizer nor LOWER touches U+0130.
    //
    // A fold rule is part of the indexed text, so changing it changes what every stored row should say.
    // That is why this is a migration and not an edit to a constant: the triggers store the rule list in
    // their own text, and the drift counter compares the index against the current rules - so a database
    // whose triggers predate this would report every row stale and then re-create the disagreement on the
    // next insert. This re-creates the three triggers from the current list and lets the same drift
    // counter decide whether to rebuild. Measured on a fresh build with no rows: the counter reported zero
    // and nothing was rebuilt, because a row only moves if its text contains one of the three characters.
    // On a database with such rows the same counter reports them and the rebuild happens for those rows'
    // table - the decision is the counter's, not this comment's.
    up(db) {
      if (!hasTable(db, 'listings') || !hasColumn(db, 'listings', 'title')) {
        return 'no listings table in this shape: search fold untouched';
      }
      ensureTrigramSearchIndex(db);
      installFlatSearchTriggers(db, SEARCH_FOLD_RULES);
      const { counts, filled } = reindexSearch(db, SEARCH_FOLD_RULES);
      const maxDepth = storedTriggerDepth(db);
      const dotted = db.prepare("SELECT COUNT(*) AS n FROM listings_fts WHERE title LIKE '%İ%' OR description LIKE '%İ%'").get().n;
      return `search fold now ${SEARCH_FOLD_RULES.length} rules: rebuilt ${filled} listing(s) `
        + `(orphaned=${counts.orphaned} missing_any=${counts.missing_any} stale=${counts.stale}), `
        + `deepest nesting ${maxDepth}, rows still holding a dotted capital I ${dotted}`;
    },
  },

  {
    version: 24,
    name: 'payment-intents-and-events',
    // Two tables, and between them the two things architect measured as missing before Paymob can go
    // live: nothing compared the amount the provider charged to the amount we asked for, and nothing
    // stopped a repeated webhook from running twice.
    //
    // `payment_intents` is the order. The amount is written here by the server when the intention is
    // created, so the webhook has something to compare against that the browser never touched.
    // `payment_events` is the receipt log, and its UNIQUE(transaction_id) is the idempotency: a provider
    // that delivers the same transaction three times cannot produce three rows or three state changes,
    // and the constraint enforces that even if the code that checks it is ever bypassed.
    //
    // `paid_at` is set once. It is the marker a feature reads to grant what was paid for, so a second
    // delivery must find it already set and change nothing - not re-stamp it, which would make "when did
    // this get paid" answer with the last retry rather than the payment.
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS payment_intents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reference TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL,
          purpose TEXT NOT NULL,
          amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
          currency TEXT NOT NULL DEFAULT 'EGP',
          provider_intention_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          paid_at TEXT,
          paid_transaction_id INTEGER,
          -- a paid intent names the transaction that paid it, and an unpaid one does not: the two cannot
          -- disagree, so a reader never has to decide which column to believe.
          CHECK ((paid_at IS NULL) = (paid_transaction_id IS NULL))
        )`);
      db.exec(`
        CREATE TABLE IF NOT EXISTS payment_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transaction_id INTEGER NOT NULL UNIQUE,
          reference TEXT NOT NULL DEFAULT '',
          intent_id INTEGER,
          amount_cents INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT '',
          success INTEGER NOT NULL,
          verdict TEXT NOT NULL,
          received_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
      // `UNIQUE` inside CREATE TABLE IF NOT EXISTS is only enforced for a table this statement creates: an
      // existing table of a different shape is left alone, and nothing else checks the index. So the
      // idempotency is also created as a named unique index, unconditionally. It fails loudly if a database
      // already holds duplicate transaction ids, which is the right outcome - those rows are the bug.
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_events_transaction ON payment_events(transaction_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_payment_events_reference ON payment_events(reference)');
      const n = db.prepare("SELECT (SELECT COUNT(*) FROM payment_intents) a, (SELECT COUNT(*) FROM payment_events) b").get();
      return `payment tables ready (intents ${n.a}, events ${n.b}); idempotency is UNIQUE(transaction_id)`;
    },
  },

  {
    version: 25,
    name: 'sale-record',
    // The agreed spec: an accepted offer is the agreement, a sale is a separate row written when the buyer
    // confirms receipt, and revenue is measured from sale rows only - never from a listing price and never
    // from an accepted offer. An agreement is not a sale (a buyer can walk away) and an offer mutates
    // (countered, withdrawn, closed), so a number built on offers rewrites itself backwards while a sale
    // row is written once.
    //
    // Three structural rules, because each one is a way a sale row could lie:
    //   - UNIQUE(listing_id): one listing, one sale. A repost is a new listing id, so nothing legitimate
    //     needs two rows for one listing, and a second insert fails loudly at insert time.
    //   - CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')): a row cannot claim a source without
    //     a price, or a price without a source. The honesty rule - a sale whose price was never recorded
    //     shows as unknown - is in the schema, not in a comment someone will simplify later.
    //   - the price is COPIED from the offer, never referenced: a sale is a record, an offer mutates.
    //
    // The backfill writes a row only where a buyer actually confirmed receipt (`offers.buyer_confirmed_at`).
    // A listing marked sold with no confirmed offer gets NO row: a listing status is not evidence that
    // money changed hands, and inventing a sale from one would put a guessed number in the column that
    // becomes the reference. Those listings are counted in the note instead, so the number exists without
    // a value attached to it.
    up(db) {
      const hasOffers = hasTable(db, 'offers');
      if (!hasTable(db, 'listings')) return 'no listings table in this shape: no sale record';
      db.exec(`
        CREATE TABLE IF NOT EXISTS sales (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          -- The UNIQUE on listing_id is NOT decoration and must not be simplified away: the confirm route
          -- writes this row with ON CONFLICT(listing_id) DO NOTHING, and SQLite refuses that statement
          -- outright when no unique index covers the named columns. Measured by removing this line: the
          -- confirm route returned a server error, so the constraint is load-bearing for the write itself
          -- and not only for the guarantee. A schema change that drops it breaks a route at runtime, not
          -- at review time.
          listing_id INTEGER NOT NULL UNIQUE,
          offer_id INTEGER,
          seller_id INTEGER NOT NULL,
          buyer_id INTEGER NOT NULL,
          price_minor INTEGER,
          price_source TEXT NOT NULL CHECK (price_source IN ('accepted_offer', 'unrecorded')),
          confirmed_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')),
          CHECK (price_minor IS NULL OR price_minor >= 0)
        )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_seller ON sales(seller_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_buyer ON sales(buyer_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_confirmed ON sales(confirmed_at)');
      if (!hasOffers) return 'sales table ready; no offers table in this shape, nothing to backfill';

      // One row per confirmed handover. `amount_minor` is the recorded price; `amount` is the same number in
      // pounds and is converted only for rows written before the minor column existed. Both are recorded
      // values, so this is a copy, not an inference.
      // The two price columns have to agree, and this checks rather than trusts. `amount_minor` is the
      // number the money triggers keep, and `amount` is the number every route writes and the user typed;
      // architect set amount_minor to 1 on a 250.75 offer and a blind copy wrote a sale at one piastre.
      // When they disagree the pounds column wins, because that is the one the seller saw, and the
      // disagreement is counted into the note so it is evidence rather than a silent choice. This is the
      // same shape as migration 12's check that a rent total equals its rate times its periods.
      const mismatched = db.prepare(`
        SELECT COUNT(*) AS n FROM offers o JOIN listings l ON l.id = o.listing_id
         WHERE o.buyer_confirmed_at IS NOT NULL AND o.amount_minor IS NOT NULL
           AND o.amount_minor <> CAST(ROUND(o.amount * 100) AS INTEGER)
      `).get().n;
      const written = db.prepare(`
        INSERT OR IGNORE INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at)
        SELECT o.listing_id, o.id, o.seller_id, o.buyer_id,
               CASE WHEN o.amount_minor IS NULL
                      OR o.amount_minor <> CAST(ROUND(o.amount * 100) AS INTEGER)
                    THEN CAST(ROUND(o.amount * 100) AS INTEGER)
                    ELSE o.amount_minor END,
               'accepted_offer', o.buyer_confirmed_at
          FROM offers o
          JOIN listings l ON l.id = o.listing_id
         WHERE o.buyer_confirmed_at IS NOT NULL
      `).run().changes;
      // Sold listings with no confirmed handover: counted, never valued.
      const unconfirmed = db.prepare(`
        SELECT COUNT(*) AS n FROM listings l
         WHERE l.status = 'sold'
           AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.listing_id = l.id)
      `).get().n;
      const unknownPrice = db.prepare('SELECT COUNT(*) AS n FROM sales WHERE price_minor IS NULL').get().n;
      return `sale record ready: ${written} row(s) from confirmed handovers, `
        + `${unknownPrice} with no recorded price, ${unconfirmed} sold listing(s) with no confirmed handover (no row written), `
        + `${mismatched} offer(s) whose amount and amount_minor disagreed (the pounds column was used)`;
    },
  },

  {
    version: 26,
    name: 'sale-without-a-buyer',
    // The seller's own button - POST /api/listings/:id/sold - marks a listing sold with no offer and often
    // with no buyer named at all. That is a sale we know nothing about, and the spec says it must show as
    // unknown rather than vanish: the dashboard reads sale rows, so without a row a sold listing shows
    // sold_total 0 and the seller sees nothing at all, which is worse than a zero they can explain.
    //
    // So buyer_id becomes nullable. Everything else about the table stays exactly as migration 25 defined
    // it, including the two CHECKs, and this migration re-creates the three indexes it drops with the old
    // table. The rebuild is guarded by a row count taken before and after, because a silent loss of sale
    // rows would be a loss of the only record of money that changed hands.
    up(db) {
      if (!hasTable(db, 'sales')) return 'no sales table in this shape: nothing to relax';
      const before = db.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
      db.exec(`
        CREATE TABLE sales_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          listing_id INTEGER NOT NULL UNIQUE,
          offer_id INTEGER,
          seller_id INTEGER NOT NULL,
          buyer_id INTEGER,
          price_minor INTEGER,
          price_source TEXT NOT NULL CHECK (price_source IN ('accepted_offer', 'unrecorded')),
          confirmed_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')),
          CHECK (price_minor IS NULL OR price_minor >= 0),
          CHECK (buyer_id IS NULL OR buyer_id <> seller_id)
        )`);
      // A sale whose buyer is its seller is the case this migration exists for: the seller pressed sold
      // themselves, and older code could record that as an offer from the seller to the seller. The CHECK
      // below forbids it, so copying such a row verbatim would abort the upgrade - architect put one
      // self-offer in a version-20 database and the upgrade died here, leaving the database at 25 and the
      // app refusing to start. It is normalised to NULL, which is exactly what "a seller's own sale" means,
      // and counted so the note says how many rows changed meaning.
      // Legacy fractions of a piastre, normalised on the way up. Every route now refuses one, but a
      // database written before those guards can hold them: the v1.0.10 fixture in this repo holds a
      // listing price that is not a whole number of piastres. The schema check treats such a row as
      // corruption, so leaving it would mean a legitimate old database refuses to start after the upgrade -
      // the failure mode this migration was already amended for. Rounding to the nearest piastre is a
      // visible, counted change recorded in the note, and the trigger keeps the twin in step.
      // Frozen, for the reason migration 12 froze its own: MONEY_COLUMNS (server/money.js) is a living list,
      // and a migration that reads it does a different thing on a database upgraded next month than on one
      // upgraded today, with both reporting user_version 26. These are the eight entries it ran with. A
      // later change to which columns hold money is a new migration, not an edit to what 26 did.
      const MONEY_COLUMNS_AT_26 = [
        { table: 'listings', column: 'price' },
        { table: 'listings', column: 'rent_deposit' },
        { table: 'offers', column: 'amount' },
        { table: 'offers', column: 'counter_amount' },
        { table: 'rent_requests', column: 'total' },
        { table: 'rent_requests', column: 'rate' },
        { table: 'wanted_posts', column: 'max_budget' },
        { table: 'price_history', column: 'price' },
      ];
      const normalised = [];
      for (const { table, column } of MONEY_COLUMNS_AT_26) {
        if (!hasTable(db, table)) continue;
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!cols.includes(column)) continue;
        const n = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IS NOT NULL AND ABS(${column} * ${MINOR_PER_EGP} - ROUND(${column} * ${MINOR_PER_EGP})) > 1e-6`).get().n;
        if (!n) continue;
        db.prepare(`UPDATE ${table} SET ${column} = ROUND(${column} * ${MINOR_PER_EGP}) / ${MINOR_PER_EGP} WHERE ${column} IS NOT NULL AND ABS(${column} * ${MINOR_PER_EGP} - ROUND(${column} * ${MINOR_PER_EGP})) > 1e-6`).run();
        normalised.push(`${n} in ${table}.${column}`);
      }
      const normalisedNote = normalised.length ? `; rounded to the nearest piastre: ${normalised.join(', ')}` : '';

      const selfSales = db.prepare('SELECT COUNT(*) AS n FROM sales WHERE buyer_id = seller_id').get().n;
      db.exec(`INSERT INTO sales_new(id, listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, created_at)
               SELECT id, listing_id, offer_id, seller_id,
                      CASE WHEN buyer_id = seller_id THEN NULL ELSE buyer_id END,
                      price_minor, price_source, confirmed_at, created_at FROM sales`);
      // What this comparison guards, stated honestly: one `INSERT ... SELECT` either copies every row or
      // aborts the whole migration, so as the code stands today this can only ever be true. It is here for
      // the edit that adds a WHERE to that SELECT - a filter someone believes is harmless - and it is the
      // only place that would notice. It does not catch a loss that happens inside a single statement,
      // because SQLite has no partial copy to compare against; it catches a later change to the query.
      const copied = db.prepare('SELECT COUNT(*) AS n FROM sales_new').get().n;
      if (copied !== before) throw new Error(`sale rebuild copied ${copied} of ${before} rows; refusing to drop the original`);
      db.exec('DROP TABLE sales');
      db.exec('ALTER TABLE sales_new RENAME TO sales');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_seller ON sales(seller_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_buyer ON sales(buyer_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_confirmed ON sales(confirmed_at)');
      const after = db.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
      if (after !== before) throw new Error(`sale rebuild lost rows: ${before} before, ${after} after`);
      const uniques = db.prepare("SELECT COUNT(*) AS n FROM pragma_index_list('sales') WHERE \"unique\"=1").get().n;

      // Two backfills, both only possible now that buyer_id can be empty.
      //
      // 1. A listing whose buyer confirmed a handover but has no sale row. Migration 25 wrote these with
      //    INSERT OR IGNORE, so a listing with two confirmed offers produced one row and the note did not
      //    mention the other - a dropped record of money changing hands. Here the latest confirmed offer
      //    wins (deterministic: by buyer_confirmed_at, then by id) and the number of listings that had more
      //    than one confirmed handover is counted into the note instead of vanishing.
      // `offers` is not in every shape this migration has to upgrade: a retention-only database has sales
      // and users and no offers at all, and preparing a statement against a missing table makes the whole
      // upgrade die - the same class of defect as naming a column an older shape lacks, one table over.
      // The sales rebuild above already treats that shape as legitimate; this reads the live schema and
      // skips the handover work when there is nothing to read, while the sold-listing backfill below still
      // runs because it never touches offers.
      const offersTable = hasTable(db, 'offers');
      const duplicates = !offersTable ? 0 : db.prepare(`
        SELECT COUNT(*) AS n FROM (
          SELECT o.listing_id FROM offers o
           WHERE o.buyer_confirmed_at IS NOT NULL
           GROUP BY o.listing_id HAVING COUNT(*) > 1
        )`).get().n;
      // A listing with more than one confirmed handover already HAS a sale row, written by migration 25,
      // and that row keeps whichever offer the INSERT OR IGNORE happened to reach first - measured on a
      // real version-20 database, three confirmed handovers at 12-01 (a self-offer, 100 EGP), 12-02
      // (250.75) and 12-03 (300.50) left the sale at 100 EGP. The note used to say "the latest was used",
      // which was true only for listings that had no row at all. The sale row is the reference for money
      // now, so the earliest agreement in it is worse than an empty one: it is a wrong number that looks
      // recorded. Reconcile those rows to the latest handover and count them.
      const dupListings = !offersTable ? [] : db.prepare(`
        SELECT o.listing_id AS listing_id
          FROM offers o
         WHERE o.buyer_confirmed_at IS NOT NULL
         GROUP BY o.listing_id HAVING COUNT(*) > 1`).all();
      let reconciled = 0;
      const latestOf = !offersTable ? null : db.prepare(`
        SELECT o.* FROM offers o
         WHERE o.listing_id = ? AND o.buyer_confirmed_at IS NOT NULL
         ORDER BY o.buyer_confirmed_at DESC, o.id DESC LIMIT 1`);
      // `AND (... IS NOT ...)` on all four columns: without it an UPDATE that writes the values a row already
      // holds still reports `.changes = 1`, so the note counted rows written rather than rows changed - two
      // listings with two handovers each, one row already holding the latest, reported 2 when 1 had changed.
      const fixRow = db.prepare(`
        UPDATE sales SET offer_id=?, buyer_id=?, price_minor=?, price_source='accepted_offer', confirmed_at=?
         WHERE listing_id=? AND price_source='accepted_offer'
           AND (offer_id IS NOT ? OR buyer_id IS NOT ? OR price_minor IS NOT ? OR confirmed_at IS NOT ?)`);
      for (const { listing_id } of dupListings) {
        const latest = latestOf.get(listing_id);
        if (!latest) continue;
        const minor = (latest.amount_minor === null || latest.amount_minor === undefined
          || latest.amount_minor !== Math.round(Number(latest.amount) * 100))
          ? Math.round(Number(latest.amount) * 100) : latest.amount_minor;
        // A non-numeric amount binds NaN as NULL and aborts the upgrade on a CHECK, naming no row, no table
        // and no listing. Corruption-only - every route validates with Number.isFinite and isWholePaisa - but
        // an abort that names nothing is unreadable at eleven at night, so it names the listing here.
        if (!Number.isFinite(minor)) {
          throw new Error(`listing ${listing_id}: its latest confirmed handover (offer ${latest.id}) has a non-numeric amount ${JSON.stringify(latest.amount)} - the sale row cannot be reconciled until that offer is fixed`);
        }
        const buyer = latest.buyer_id === latest.seller_id ? null : latest.buyer_id;
        reconciled += fixRow.run(latest.id, buyer, minor, latest.buyer_confirmed_at, listing_id, latest.id, buyer, minor, latest.buyer_confirmed_at).changes;
      }

      // The reconciliation above refuses a non-numeric amount by name; this backfill records the same input
      // as an unknown price. That difference is deliberate and must not be "fixed" into agreement: the
      // reconciliation already has a sale row whose price it cannot invent, so refusing is the honest move,
      // while the backfill is creating a row and has a truthful representation for "no price" - refusing here
      // would block every other listing in the database over a value nobody can act on.
      const backfilled = !offersTable ? 0 : db.prepare(`
        INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at)
        SELECT o.listing_id, o.id, o.seller_id,
               CASE WHEN o.buyer_id = o.seller_id THEN NULL ELSE o.buyer_id END,
               -- A non-numeric amount is not a price of zero. Without this the row was written as 0 with
               -- 'accepted_offer', which the CHECK accepts and the seller's dashboard counted as a priced
               -- sale - the reconciliation path refuses the same input with a named error, and two paths
               -- disagreeing about the same input is the defect. The honest shape already exists in the
               -- schema: a sale whose price was never recorded is NULL with 'unrecorded'.
               CASE WHEN typeof(o.amount) NOT IN ('integer', 'real') THEN NULL
                    WHEN o.amount_minor IS NULL OR o.amount_minor <> CAST(ROUND(o.amount * 100) AS INTEGER)
                    THEN CAST(ROUND(o.amount * 100) AS INTEGER)
                    ELSE o.amount_minor END,
               CASE WHEN typeof(o.amount) NOT IN ('integer', 'real') THEN 'unrecorded' ELSE 'accepted_offer' END,
               o.buyer_confirmed_at
          FROM offers o
         WHERE o.buyer_confirmed_at IS NOT NULL
           AND o.id = (SELECT o2.id FROM offers o2
                        WHERE o2.listing_id = o.listing_id AND o2.buyer_confirmed_at IS NOT NULL
                        ORDER BY o2.buyer_confirmed_at DESC, o2.id DESC LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.listing_id = o.listing_id)
      `).run().changes;
      // Counted from the rows themselves, not from the statement: a backfilled row with `unrecorded` used to
      // fall into the "N backfilled" number alone, so a reader learned a sale was recorded and never learned
      // its price had been dropped. This is the number that says so.
      const backfilledNoPrice = !offersTable ? 0 : db.prepare(`
        SELECT COUNT(*) AS n FROM sales s JOIN offers o ON o.id = s.offer_id
         WHERE s.price_source = 'unrecorded' AND typeof(o.amount) NOT IN ('integer', 'real')`).get().n;

      // 2. A listing marked sold with no confirmed handover at all. At version 25 this was counted and
      //    never written, because buyer_id was NOT NULL and there was no buyer to name. Now the honest row
      //    exists: the sale happened as far as the seller knows, and its price is unknown.
      // `listings.sold_at` is not in every shape this migration has to upgrade: an older database reaches
      // version 26 with the column absent, and naming it in the SELECT makes `prepare` throw - "no such
      // column: l.sold_at" - so the whole upgrade died on the oldest databases, which are the ones a
      // migration exists for. Read the live shape first and fall back to "now" when the column is missing:
      // the date is then unknown - and the row says the upgrade time, which is NOT that date; see the count in
      // the note below. The row itself is the part that matters.
      const listingColumns = db.prepare('PRAGMA table_info(listings)').all().map((c) => c.name);
      const soldAt = listingColumns.includes('sold_at') ? "COALESCE(l.sold_at, datetime('now'))" : "datetime('now')";
      // NOT a verified sale date: when listings.sold_at is NULL or the column is absent, `confirmed_at` below
      // is the moment of THIS upgrade. The row exists and its date does not. The count is taken before the
      // insert, from the listings that will fall back, and goes into the note so it is evidence. Nothing
      // here marks those rows afterwards, so a later reader cannot tell them apart from a recorded date
      // (docs/gaps.md item 10); the stored values are left as they are.
      const upgradeDated = listingColumns.includes('sold_at')
        ? db.prepare(`SELECT COUNT(*) AS n FROM listings l WHERE l.status = 'sold' AND l.sold_at IS NULL
                       AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.listing_id = l.id)`).get().n
        : db.prepare(`SELECT COUNT(*) AS n FROM listings l WHERE l.status = 'sold'
                       AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.listing_id = l.id)`).get().n;
      const soldUnrecorded = db.prepare(`
        INSERT INTO sales(listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at)
        SELECT l.id, NULL, l.user_id, NULL, NULL, 'unrecorded',
               ${soldAt}
          FROM listings l
         WHERE l.status = 'sold'
           AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.listing_id = l.id)
      `).run().changes;

      return `sales.buyer_id may now be empty (a seller's own sale); ${after} row(s) preserved, `
        + `${selfSales} self-sale(s) normalised to no buyer, ${uniques} unique index(es); `
        + `${backfilled} sale row(s) backfilled from confirmed handovers (${backfilledNoPrice} with no usable price), `
        + `${reconciled} existing sale row(s) reconciled to the latest of ${duplicates} listing(s) with more than one confirmed handover, `
        + `${soldUnrecorded} sold listing(s) recorded as an unknown-price sale, of which ${upgradeDated} carry the time of this upgrade as their date (NOT a verified sale date: the real date is unknown)` + normalisedNote;
    },
  },


  {
    version: 27,
    name: 'who-proposed-the-counter',
    // `offers` records the two parties (buyer_id, seller_id) and never the direction of the proposal, so
    // the old code inferred direction from the caller: it assumed the seller is always the one deciding.
    // A seller's counter was therefore a `pending` row the seller alone could answer, and the buyer it was
    // addressed to had no accept path at all. The status now says who proposed: `pending` is the buyer's
    // proposal waiting on the seller, `counter_pending` is the seller's waiting on the buyer.
    //
    // Rows written by the old shape (a seller's counter stored as a `pending` row naming the buyer) are
    // NOT relabelled here. Nothing system-owned records who wrote a legacy row: `offers` has the two parties
    // and never the direction. The things that look like evidence are not links. The note is text the
    // proposer typed, so a buyer can type the seller's counter wording on their own offer. An earlier
    // 'countered' row on the same listing whose counter_amount equals this row's amount is also not proof:
    // a buyer whose offer was countered and declined can offer that exact amount next. Reassigning who may
    // accept or decline money on either guess could hand a seller's decision to the buyer, or the other way
    // round, so every legacy `pending` row stays `pending`, untouched, and this migration counts the ones
    // that look like counters so the owner can decide what to do with them. Rows written from now on carry
    // the direction in the status (`counter_pending`), written by the server, not inferred.
    up(db) {
      if (!hasTable(db, 'offers')) return 'no offers table in this shape: nothing to relabel';
      // What this guard protects, precisely: a table shape that a test builds by hand, not a database a
      // customer has. `counter_amount` is in the first-release schema and in every shipped database (the
      // version-20 fixture included, checked with PRAGMA table_info), so no customer database lacks it. The
      // shape that lacks it is `tests/m26-handover-fixture.test.mjs`, which names only the columns it needs.
      // The guard stays because a migration that dies on a narrow shape stops the app from starting at all,
      // and a shape being a fixture today does not mean it will be one tomorrow - but nobody should read it
      // as evidence of a live defect. Without the column there was never a counter branch, so there is
      // nothing to relabel: skip and say so.
      const offerColumns = db.prepare('PRAGMA table_info(offers)').all().map((c) => c.name);
      if (!offerColumns.includes('counter_amount')) {
        return 'offers has no counter_amount column in this shape: no counter offer can exist, nothing to relabel';
      }
      // Counted from the table, never from a write: this migration writes nothing to offers.
      const looksLikeCounter = (extra) => db.prepare(`
        SELECT COUNT(*) AS n FROM offers c
         WHERE c.status = 'pending' ${extra}`).get().n;
      const parent = `AND EXISTS (SELECT 1 FROM offers p WHERE p.listing_id = c.listing_id AND p.id <> c.id
                          AND p.status = 'countered' AND p.counter_amount = c.amount)`;
      const wording = `AND c.note = 'عرض مضاد من البائع'`;
      const both = looksLikeCounter(`${parent} ${wording}`);
      const parentOnly = looksLikeCounter(`${parent} AND COALESCE(c.note, '') <> 'عرض مضاد من البائع'`);
      const wordingOnly = looksLikeCounter(`${wording} AND NOT ${parent.slice(4)}`);
      const pendingTotal = looksLikeCounter('');
      return `no offer row changed: ${pendingTotal} pending row(s) kept as pending; of those, `
        + `${both} match a countered parent and carry the counter wording, ${parentOnly} match a countered parent only, `
        + `${wordingOnly} carry the wording only - origin of every one is unproven, so none was relabelled`;
    },
  },

  {
    version: 28,
    name: 'sold-at-that-was-never-added',
    // `listings.sold_at` is in the first-release CREATE TABLE and in no migration and no ensureColumn
    // entry, so a database whose listings table predates the column never gets it. Nothing in the migration
    // chain notices: migration 26 reads the live shape and falls back to `datetime('now')` when the column
    // is missing, which is the right thing to do while migrating but leaves the database short a column.
    // The first thing that does notice is `server/seed.js`, whose INSERT names `sold_at`, and it fails before
    // the server listens - loudly, but it names seed.js and not the database, so the message points at the
    // wrong file. Measured: a version-20 database with the column dropped and no users dies with
    // `SqliteError: table listings has no column named sold_at` and never answers a request.
    //
    // A migration rather than a boot-time ALTER, for the reason migration 11 already wrote down: a boot-time
    // repair runs on every boot, leaves no record, cannot be replayed against a snapshot that predates it,
    // and hides the day a column is misspelled. A version lands in migration_log and can be tested against
    // the saved databases.
    //
    // Existing sold rows come out NULL, and NULL is the honest value: it says the date is unknown. Inventing
    // `datetime('now')` would claim every old sale completed at upgrade time. Every reader already copes
    // with a NULL date (`l.sold_at &&`, `sold_at IS NOT NULL`, the partial index on status='sold', and the
    // COALESCEs in 25 and 26), so nothing downstream needs to change.
    up(db) {
      if (!hasTable(db, 'listings')) return 'no listings table in this shape: nothing to add';
      if (hasColumn(db, 'listings', 'sold_at')) return 'listings.sold_at already present: nothing to do';
      db.exec('ALTER TABLE listings ADD COLUMN sold_at TEXT');
      // Counted after the write, from the table, not from the statement: this is the number of rows whose
      // sale date is now known to be unknown, and a reader should not have to infer it.
      const unknown = db.prepare("SELECT COUNT(*) AS n FROM listings WHERE status='sold' AND sold_at IS NULL").get().n;
      return `listings.sold_at added (TEXT, NULL); ${unknown} sold listing(s) now carry an unknown sale date rather than an invented one`;
    },
  },

  {
    version: 29,
    name: 'sale-price-from-unusable-amount',
    // Migration 25 wrote a sale from every confirmed handover with `CAST(ROUND(o.amount * 100) AS INTEGER)`.
    // For an `amount` that is not a well-formed number, SQLite reads it as 0, so the row came out priced 0
    // with source 'accepted_offer' - a recorded, priced sale of nothing - and migration 26 only handles new
    // rows and duplicate listings, so an existing row stayed that way. The honest shape is already in the
    // schema: NULL with 'unrecorded', which the seller's totals skip.
    //
    // ONE classifier decides what is invalid, and the write and the post-check both use it. They were two
    // different expressions for one turn and they disagreed: a valid text zero ('0.00' stored as TEXT in a
    // shape without numeric affinity) was kept by the classifier and then counted as still-invalid by the
    // guard, so the upgrade aborted on a database it had already handled correctly.
    //
    // Grounds for "unusable", each measured: every supported legacy schema declares `offers.amount REAL`
    // (initial commit server/db.js; tests/fixtures/legacy-v1.0.10.sqlite, typeof(amount) = real on its rows),
    // so REAL affinity turns a well-formed number written as text into a number and only a value that is not
    // a well-formed number stays TEXT. Belt and braces for other shapes: the stored text must also fail a
    // plain-decimal test. A digit inside a text value is not proof of a price: '0abc' is corrected like 'abc'.
    //
    // Provenance is checked before a row is touched, and anything it cannot establish is UNRESOLVED: left
    // alone, counted, and named by internal id so a person can look. A row is corrected only when the sale
    // names an offer that exists, that offer belongs to the same listing, the parties agree, and the offer
    // carries a buyer confirmation. The one party shape a supported writer does produce is allowed: migration
    // 26 normalises a self-sale's buyer to NULL while the offer still names the seller as buyer.
    //
    // Only price_minor and price_source are written. No date, buyer, seller or offer reference is touched.
    up(db) {
      if (!hasTable(db, 'sales') || !hasTable(db, 'offers')) return 'no sales or offers table in this shape: nothing to correct';
      const plainDecimal = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
      const read = () => db.prepare(`
        SELECT s.id AS sale_id, s.listing_id AS sale_listing, s.offer_id AS sale_offer,
               s.seller_id AS sale_seller, s.buyer_id AS sale_buyer,
               o.id AS offer_id, o.listing_id AS offer_listing, o.seller_id AS offer_seller,
               o.buyer_id AS offer_buyer, o.buyer_confirmed_at AS offer_confirmed,
               o.amount AS amount, typeof(o.amount) AS amount_type
          FROM sales s LEFT JOIN offers o ON o.id = s.offer_id
         WHERE s.price_source = 'accepted_offer' AND s.price_minor = 0
         ORDER BY s.id`).all();
      // The single definition. Every branch is a stored fact, never a guess.
      const classify = (r) => {
        if (r.sale_offer === null) return 'no-offer';
        if (r.offer_id === null) return 'offer-missing';
        if (r.offer_listing !== r.sale_listing) return 'offer-other-listing';
        if (r.sale_seller !== r.offer_seller) return 'party-mismatch';
        const selfSale = r.offer_buyer === r.offer_seller && r.sale_buyer === null;
        if (!(r.sale_buyer === r.offer_buyer || selfSale)) return 'party-mismatch';
        if (!r.offer_confirmed) return 'offer-unconfirmed';
        if (r.amount_type === 'integer' || r.amount_type === 'real') return 'numeric-zero';
        if (r.amount_type !== 'text') return 'amount-not-text';
        const text = String(r.amount).trim();
        return text !== '' && plainDecimal.test(text) ? 'text-zero-valid' : 'invalid';
      };
      // The postcondition is checked on the exact candidate rows and their persisted values, not on a
      // re-classification alone: a write that silently did nothing would look identical to one that worked
      // if the only check were "no invalid rows remain" on a fresh read of a different query.
      const snapshot = () => db.prepare(`SELECT id, listing_id, offer_id, seller_id, buyer_id, price_minor,
                                                price_source, confirmed_at, created_at FROM sales ORDER BY id`).all();
      const fix = db.prepare(`UPDATE sales SET price_minor = NULL, price_source = 'unrecorded'
                               WHERE id = ? AND price_minor = 0 AND price_source = 'accepted_offer'`);
      const before = snapshot();
      const candidates = [];
      for (const r of read()) if (classify(r) === 'invalid') candidates.push(r.sale_id);
      for (const id of candidates) {
        const changed = fix.run(id).changes;
        if (changed !== 1) throw new Error(`sale id ${id} was classified invalid but the correction changed ${changed} row(s); refusing to continue`);
      }
      // 1. every candidate carries the corrected values
      const afterRows = snapshot();
      const afterById = new Map(afterRows.map((r) => [r.id, r]));
      for (const id of candidates) {
        const row = afterById.get(id);
        if (!row) throw new Error(`sale id ${id} disappeared during the correction`);
        if (row.price_minor !== null || row.price_source !== 'unrecorded') {
          throw new Error(`sale id ${id} is still ${row.price_minor} / ${row.price_source} after the correction`);
        }
        const was = before.find((r) => r.id === id);
        for (const col of ['listing_id', 'offer_id', 'seller_id', 'buyer_id', 'confirmed_at', 'created_at']) {
          if (row[col] !== was[col]) throw new Error(`sale id ${id} changed ${col} during a price correction`);
        }
      }
      // 2. no row outside the candidate set moved at all
      const candidatesSet = new Set(candidates);
      for (const row of afterRows) {
        if (candidatesSet.has(row.id)) continue;
        const was = before.find((r) => r.id === row.id);
        if (!was) throw new Error(`sale id ${row.id} appeared during the price correction`);
        for (const col of ['listing_id', 'offer_id', 'seller_id', 'buyer_id', 'price_minor', 'price_source', 'confirmed_at', 'created_at']) {
          if (row[col] !== was[col]) throw new Error(`sale id ${row.id} changed ${col} although it was not a candidate`);
        }
      }
      // 3. the same classifier on a fresh read still finds nothing invalid
      const leftInvalid = read().filter((r) => classify(r) === 'invalid');
      if (leftInvalid.length) throw new Error(`sale price correction left ${leftInvalid.length} unusable price(s) in place: sale id(s) ${leftInvalid.map((r) => r.sale_id).join(', ')}`);
      const corrected = candidates.length;
      const kept = read();
      const by = {};
      for (const r of kept) { const k = classify(r); (by[k] = by[k] || []).push(r.sale_id); }
      const unresolved = kept.filter((r) => !['numeric-zero', 'text-zero-valid'].includes(classify(r)));
      const parts = Object.entries(by).filter(([k]) => !['numeric-zero', 'text-zero-valid'].includes(k))
        .map(([k, ids]) => `${k}: ${ids.length}${ids.length ? ` (sale id(s) ${ids.slice(0, 50).join(', ')}${ids.length > 50 ? ', …' : ''})` : ''}`);
      return `${corrected} sale(s) priced 0 from an offer whose amount is not a well-formed number reset to unrecorded; `
        + `kept: ${(by['numeric-zero'] || []).length} genuine numeric zero(s), ${(by['text-zero-valid'] || []).length} plain-decimal text zero(s); `
        + `unresolved, left alone: ${unresolved.length}${parts.length ? ' - ' + parts.join('; ') : ''}`;
    },
  },
  {
    version: 30,
    name: 'sale-cycle',
    // One listing id can denote more than one sale: repost reuses the id, so the same ad is sold, relisted and
    // sold again. Until now `sales` allowed one row per listing forever, so a second sale was either dropped
    // (when the first was priced) or overwrote the first (when the first had no price) - both measured.
    //
    // This adds a cycle token to the three places that need it and nothing else. The token is minted when a sale
    // cycle starts (a fresh offer, a direct mark-sold, a repost of a sold listing) and copied onto the offers made
    // in that cycle and onto the sale written for it. It is NOT a count of sales and it is not derived from any
    // date or status: the only claim a token makes is "this row belongs to a different sale cycle than that one".
    //
    // Every existing row keeps NULL = untracked. Nothing is assigned an ordinal: a listing may already have lost
    // a sale to the defect above, so a stored sale row cannot be called "the first", and a pending offer cannot be
    // called "current". Rows that cannot be tied to a cycle are read-only in the application and visible as
    // history (docs/gaps.md item 12).
    up(db) {
      const addColumn = (table, column) => {
        if (!hasTable(db, table)) return;
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER`);
      };
      addColumn('listings', 'sale_cycle');
      addColumn('offers', 'sale_cycle');
      if (!hasTable(db, 'sales')) return 'sale cycle columns ready; no sales table in this shape';
      const cols = db.prepare('PRAGMA table_info(sales)').all().map((c) => c.name);
      if (!cols.includes('sale_cycle')) {
        const before = db.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
        db.exec(`
          CREATE TABLE sales_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            listing_id INTEGER NOT NULL,
            offer_id INTEGER,
            seller_id INTEGER NOT NULL,
            buyer_id INTEGER,
            price_minor INTEGER,
            price_source TEXT NOT NULL CHECK (price_source IN ('accepted_offer', 'unrecorded')),
            confirmed_at TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            sale_cycle INTEGER,
            CHECK ((price_minor IS NULL) = (price_source = 'unrecorded')),
            CHECK (price_minor IS NULL OR price_minor >= 0),
            CHECK (buyer_id IS NULL OR buyer_id <> seller_id),
            UNIQUE (listing_id, sale_cycle)
          )`);
        db.exec(`INSERT INTO sales_new(id, listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, created_at, sale_cycle)
                 SELECT id, listing_id, offer_id, seller_id, buyer_id, price_minor, price_source, confirmed_at, created_at, NULL FROM sales`);
        const copied = db.prepare('SELECT COUNT(*) AS n FROM sales_new').get().n;
        if (copied !== before) throw new Error(`sale rebuild copied ${copied} of ${before} rows; refusing to drop the original`);
        db.exec('DROP TABLE sales');
        db.exec('ALTER TABLE sales_new RENAME TO sales');
        db.exec('CREATE INDEX IF NOT EXISTS idx_sales_seller ON sales(seller_id)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_sales_buyer ON sales(buyer_id)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_sales_confirmed ON sales(confirmed_at)');
        const after = db.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
        if (after !== before) throw new Error(`sale rebuild lost rows: ${before} before, ${after} after`);
      }
      // One untracked row per listing: UNIQUE(listing_id, sale_cycle) cannot do this, because SQLite treats
      // NULLs as distinct, and that is exactly the shape a legacy database holds.
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_one_untracked ON sales(listing_id) WHERE sale_cycle IS NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sales_cycle ON sales(listing_id, sale_cycle)');
      // Only when the shape has an offers table: a database built by a narrow fixture (the retention tests do
      // exactly that) has none, and naming a missing table makes the whole migration throw.
      if (hasTable(db, 'offers')) db.exec('CREATE INDEX IF NOT EXISTS idx_offers_cycle ON offers(listing_id, sale_cycle)');
      const untracked = db.prepare('SELECT COUNT(*) AS n FROM sales WHERE sale_cycle IS NULL').get().n;
      return `sale cycle ready: ${untracked} existing sale row(s) left untracked (no ordinal assigned), `
        + 'one untracked row per listing enforced, offers and sales carry the cycle they belong to';
    },
  },
  {
    version: 31,
    name: 'wanted-offers',
    // A wanted post is answered with one of the seller's own ads, and until now that answer existed only as a
    // notification: nothing recorded who offered what on which request. That is enough for a message and not
    // enough for the thing itself - the person who asked cannot accept or decline an offer, the seller cannot see
    // «عروضي», and the same ad could be offered on the same request again and again, each time writing another
    // notification. The row is the model; the notification is a side effect of it.
    //
    // Nothing is backfilled. Past offers live only as notification rows, and reading them back would be a guess
    // about which notification meant which ad on which request. So the table starts empty: the first repeat
    // offer on an older request is accepted once, then refused like any other. Recorded in docs/gaps.md #24.
    up(db) {
      if (!hasTable(db, 'wanted_posts')) return 'wanted offers need wanted_posts; nothing to add in this shape';
      db.exec(`CREATE TABLE IF NOT EXISTS wanted_offers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wanted_id INTEGER NOT NULL,
        listing_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      // One ad can answer one request once. The pair is the identity of the offer, not the person: the same
      // seller with two ads may answer the same request twice, and the same ad cannot answer it twice.
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_wanted_offers_pair ON wanted_offers(wanted_id, listing_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_wanted_offers_user ON wanted_offers(user_id, wanted_id)');
      const n = db.prepare('SELECT COUNT(*) AS n FROM wanted_offers').get().n;
      return `wanted offers ready: ${n} row(s), one ad answers one request once, no backfill (past offers were notifications only)`;
    },
  },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function currentVersion(db) {
  return db.pragma('user_version', { simple: true });
}

// What ran, when, and from which snapshot. `user_version` says where the schema is; it cannot say when
// it got there or which backup to go back to, and that is the question asked after a bad deploy.
function ensureLog(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS migration_log (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    app_version TEXT DEFAULT '',
    backup_path TEXT DEFAULT '',
    note TEXT DEFAULT ''
  )`);
}

// The rollback policy is a snapshot, not a down migration: SQLite cannot undo a dropped column, and a
// hand-written `down` that has never been run is a promise, not a plan. So a run that has work to do
// takes a backup first when it is told where to put one, records the path, and a failed migration rolls
// back its own transaction and leaves the database at the version it was on.
/**
 * @param {*} db
 * @param {{ log?: (m: string) => void, check?: boolean, backupPath?: string, appVersion?: string }} [opts]
 */
export function runMigrations(db, { log = () => {}, check = true, backupPath = '', appVersion = process.env.npm_package_version || '' } = {}) {
  const from = currentVersion(db);
  if (from > LATEST_VERSION) {
    throw new Error(`the database is at schema version ${from} but this build knows ${LATEST_VERSION}: this code is older than the data. Deploy the newer build; do not open it with this one.`);
  }
  const applied = [];
  // Foreign key enforcement is switched off for the whole run, before any transaction opens: the
  // pragma cannot change inside one, and with it on, DROP TABLE on a rebuilt parent silently cascades
  // into the child rows the migration is trying to keep.
  const fkWasOn = !!db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  ensureLog(db);
  try {
    for (const m of MIGRATIONS) {
      if (m.version <= from) continue;
      let note = '';
      // One transaction per migration: the DDL and the version number move together, so a failure half
      // way leaves the database on the previous version with its rows intact.
      db.transaction(() => {
        note = m.up(db) || '';
        db.pragma(`user_version = ${m.version}`);
        db.prepare('INSERT OR REPLACE INTO migration_log(version,name,app_version,backup_path,note) VALUES (?,?,?,?,?)')
          .run(m.version, m.name, String(appVersion), String(backupPath || ''), String(note).slice(0, 2000));
      })();
      applied.push(m.version);
      log(`migration ${m.version} ${m.name}${note ? ` — ${note}` : ''}`);
    }
  } finally {
    db.pragma(`foreign_keys = ${fkWasOn ? 'ON' : 'OFF'}`);
  }
  if (!check) return { from, to: currentVersion(db), applied, report: null };
  const report = checkSchema(db, { latestVersion: LATEST_VERSION });
  if (!report.ok) throw new Error(`schema check failed after migrations: ${report.problems.join('; ')}`);
  for (const w of report.warnings) log(`schema warning: ${w}`);
  return { from, to: currentVersion(db), applied, report };
}
