// The inventory of every file this server wrote to disk.
//
// Why this file exists: chat images were written to disk with no row anywhere. The only trace of a
// chat photo was the '/chat-media/...' string inside messages.body, so any cleanup built on "a file
// with no row is garbage" would have deleted real conversation photos. Now every write path records
// one row here, and the row is the inventory: one file on disk, one row in media.
//
// The rules that must not drift:
//   - A row is written where the file is written, never afterwards.
//   - `key` is the public path the client receives ('/uploads/x.webp', '/chat-media/y.webp').
//   - Rows with legacy=1 are files that existed before this table. Cleanup must never delete them.
//   - The quota only blocks new bytes. An account already over the line keeps editing and deleting;
//     it just cannot add. Nothing is closed retroactively.
//   - Recording is idempotent on `key`, so a path that is re-sent (edit, re-post) never doubles up.
//     The table has one row per file, so `kind` records what the file was first uploaded for:
//     the same bytes used as both an avatar and a listing photo keep the first label. The row is
//     the inventory, not the reference graph; which listing or message points at the file is
//     answered by listing_images / users.avatar / messages.body.
//
// The table itself is the architect's (migration 13). If this build runs against a database that
// does not have it yet, recording turns into a no-op instead of a 500 on every upload: a deploy
// order slip must not take the marketplace down.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from './db.js';

// 100 MB per account, and this is the one place it changes.
//
// Where the number comes from: a listing may carry up to 8 photos, and a phone photo re-encoded by
// the upload path lands around 500 KB, so one photographed listing costs about 4 MB. 100 MB is
// roughly 25 photographed listings, which fits a person clearing out a house without ever meeting
// the wall, while an account that keeps every ad forever still has a ceiling. Below that, an active
// seller hits the limit mid-clear-out and stops using the app; above it, nothing supports the number.
// Revisit when there are real users: read `SELECT user_id, SUM(bytes) FROM media GROUP BY user_id`
// and set the cap from the top of the real distribution instead of from this arithmetic.
const configured = Number(process.env.SOUQ_MEDIA_QUOTA_BYTES);
export const MEDIA_QUOTA_BYTES = Number.isFinite(configured) && configured > 0 ? configured : 100 * 1024 * 1024;

// Which columns the table actually has. Migration 14 adds message_id and conversation_id; a build
// that runs against a database from before it must still record uploads instead of failing every
// request, so the insert names them only when they are there. Read once, from the schema itself.
let mediaCols = null;
const mediaColumns = () => {
  if (mediaCols === null) {
    try { mediaCols = new Set(db.prepare('PRAGMA table_info(media)').all().map((c) => c.name)); }
    catch { mediaCols = new Set(); }
  }
  return mediaCols;
};

let tableReady = null;
const hasMediaTable = () => {
  if (tableReady === null) {
    try { tableReady = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media'").get(); }
    catch { tableReady = false; }
  }
  return tableReady;
};

export const fileBytes = (dir, name) => {
  try { return fs.statSync(path.join(dir, name)).size; } catch { return 0; }
};

export const fileChecksum = (dir, name) => {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex'); }
  catch { return ''; }
};

// Incoming image bytes before we know the encoded size on disk. Base64 carries 3 bytes per 4
// characters; anything that is already a path adds nothing, because that file was counted when it
// was uploaded.
export const dataUrlBytes = (list) => (Array.isArray(list) ? list : []).reduce((sum, x) => {
  if (typeof x !== 'string' || !x.startsWith('data:')) return sum;
  const comma = x.indexOf(',');
  if (comma < 0) return sum;
  return sum + Math.floor(((x.length - comma - 1) * 3) / 4);
}, 0);

// Idempotent on key: the same path never gets a second row.
export function recordMedia({ userId = null, kind, key, bytes = 0, checksum = '', legacy = 0, messageId = null, conversationId = null }) {
  if (!hasMediaTable() || !key) return null;
  const cols = mediaColumns();
  const link = cols.has('message_id') && cols.has('conversation_id');
  try {
    const names = ['user_id', 'kind', 'key', 'bytes', 'checksum', 'legacy'].concat(link ? ['message_id', 'conversation_id'] : []);
    const values = [userId, kind, key, bytes, checksum, legacy ? 1 : 0].concat(link ? [messageId, conversationId] : []);
    // Re-recording the same key is how a wrong row gets fixed. A row written before the file could
    // be measured (bytes 0), or before its owner was known (user_id NULL), is corrected by the next
    // record of that key; and a real size is never overwritten by a 0 that only means "the file was
    // not there this time". DO NOTHING would have left such a row wrong for good.
    const updates = [
      'bytes = CASE WHEN excluded.bytes > 0 THEN excluded.bytes ELSE media.bytes END',
      "checksum = CASE WHEN excluded.checksum <> '' THEN excluded.checksum ELSE media.checksum END",
      'user_id = COALESCE(media.user_id, excluded.user_id)',
      'kind = CASE WHEN media.bytes = 0 THEN excluded.kind ELSE media.kind END',
    ];
    if (link) updates.push('message_id = COALESCE(media.message_id, excluded.message_id)', 'conversation_id = COALESCE(media.conversation_id, excluded.conversation_id)');
    db.prepare(`INSERT INTO media(${names.join(',')}) VALUES (${names.map(() => '?').join(',')})
      ON CONFLICT(key) DO UPDATE SET ${updates.join(', ')}`).run(...values);
    const row = db.prepare('SELECT id FROM media WHERE key=?').get(key);
    return row ? Number(row.id) : null;
  } catch (e) {
    // Recording must never fail the upload it is describing: the file is already on disk and the
    // user's request is legitimate. The startup schema check is what surfaces a broken table.
    console.error('media record failed', String(e && e.message));
    return null;
  }
}

// The one check for a '/uploads/...' path a client sends back to us. Called from sanitizeImageList,
// which every image list passes through, so creation and editing cannot drift apart again.
//   error - refuse the request: not a filename at all, wrong type, missing file, or a file that is
//           not this account's
export function checkUploadedImagePath(userId, url, uploadsDir) {
  const name = String(url || '').slice('/uploads/'.length);
  // A name that is not a plain filename is refused, not dropped. Dropping rewrites the list in
  // silence, and on an edit that means a listing loses its photos because someone sent one bad
  // path: the request has to fail so the client can see it.
  if (!/^[\w.-]+$/.test(name)) return { error: { status: 400, body: { error: 'invalid image path', field: 'images' } } };
  if (!/\.(png|jpe?g|webp|gif)$/i.test(name)) {
    return { error: { status: 400, body: { error: 'image must be png, jpeg, webp or gif', field: 'images' } } };
  }
  if (!fs.existsSync(path.join(uploadsDir, name))) {
    return { error: { status: 400, body: { error: 'image file not found', field: 'images' } } };
  }
  if (!ownsMedia(userId, '/uploads/' + name)) {
    return { error: { status: 403, body: { error: 'not your file', field: 'images' } } };
  }
  return { name };
}

// Who may read a file this server stored. The whole rule lives here: the owner, the other party to
// a conversation the owner actually sent it in, and an admin, whose read is written down before it
// is answered. A route that writes this rule out by hand drifts the moment the rule changes, and
// that is exactly how the write side grew a hole; so routes call this and compare nothing.
export function canReadMedia(user, key) {
  const row = hasMediaTable() ? mediaRow(key) : null;
  const ownerId = row && row.user_id ? row.user_id : null;
  // `body = ?` and never LIKE: the index on messages(body) only serves equality
  const references = db.prepare(`SELECT m.sender_id, c.buyer_id, c.seller_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.body=? ORDER BY m.id`).all(key);
  if (ownerId && ownerId === user.id) return { allowed: true, known: true, via: 'owner', media: row };
  for (const r of references) {
    if (r.buyer_id !== user.id && r.seller_id !== user.id) continue;      // must be in that conversation
    if (ownerId && r.sender_id === ownerId) return { allowed: true, known: true, via: 'conversation', media: row };
  }
  if (user && user.is_admin) {
    // access stays, the trace does not: reading someone's private photo is a capability that has to
    // be accountable afterwards, so the row is written here, with the decision that used it
    auditMediaRead(user.id, row, key);
    return { allowed: true, known: true, via: 'admin', media: row };
  }
  // a known file is forbidden; an unknown one does not exist, and saying which is which would
  // confirm the existence of other people's photos
  return { allowed: false, known: !!row || references.length > 0, via: null, media: row };
}

// Same table and shape as the admin audit helper in index.js. Written here rather than imported so
// this file does not depend on the server module: the read rule and its trail stay together.
function auditMediaRead(adminId, row, key) {
  try {
    db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, detail) VALUES (?,?,?,?,?)')
      .run(adminId, 'chat_media_read', 'media', row ? row.id : null, JSON.stringify({ key }).slice(0, 300));
  } catch (e) {
    console.error('audit failed', String(e && e.message));
  }
}

export function mediaRow(key) {
  if (!hasMediaTable() || !key) return null;
  try { return db.prepare('SELECT * FROM media WHERE key=?').get(key) || null; } catch { return null; }
}

// Ownership for a path a client sends back to us. A file with no row belongs to nobody: those
// predate the inventory, and refusing is the safe default. An account that could claim any file by
// naming it is exactly the bug this closes.
export function ownsMedia(userId, key) {
  const row = mediaRow(key);
  return !!row && !!userId && row.user_id === userId;
}

// The cap counts the sum of `bytes` over this user's media rows. Nothing in this server deletes a
// media row when a listing, message or avatar is replaced or removed, so the cap never opens back up:
// delete and re-upload does not buy a single extra byte. The cost is that a user cannot reclaim space
// they stopped using; freeing space belongs with the cleanup job (P2), not with this counter.
export function mediaUsage(userId) {
  if (!hasMediaTable() || !userId) return 0;
  try { return Number(db.prepare('SELECT COALESCE(SUM(bytes),0) AS b FROM media WHERE user_id=?').get(userId).b) || 0; }
  catch { return 0; }
}

export function overQuota(userId, addBytes) {
  if (!Number.isFinite(addBytes) || addBytes <= 0) return false;
  return mediaUsage(userId) + addBytes > MEDIA_QUOTA_BYTES;
}

export const quotaBody = (userId) => ({
  error: 'storage quota reached',
  used_bytes: mediaUsage(userId),
  limit_bytes: MEDIA_QUOTA_BYTES,
  hint: 'امسح صور من إعلانات قديمة أو احذف إعلان، وبعدها ارفع تاني',
});
