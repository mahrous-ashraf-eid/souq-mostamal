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
import { checkSchema } from './schema-check.js';
import { MONEY_COLUMNS, MINOR_PER_EGP } from './money.js';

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
  const uniqueBefore = db.prepare(`PRAGMA index_list(${table})`).all().filter((i) => i.unique).length;
  const indexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table).map((r) => r.sql);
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

  const uniqueAfter = db.prepare(`PRAGMA index_list(${table})`).all().filter((i) => i.unique).length;
  if (uniqueAfter < uniqueBefore) throw new Error(`${table}: rebuild lost a unique constraint (${uniqueBefore} -> ${uniqueAfter})`);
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
      const subPaisa = [];
      let converted = 0;
      let worst = 0;
      for (const { table, column, minor } of MONEY_COLUMNS) {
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
