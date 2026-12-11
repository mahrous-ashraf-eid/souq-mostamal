// Retention windows and the soft-delete / purge behaviour that depends on them.
//
// Every window lives here and is read from the environment, so a change of policy is a config change
// and not a migration or a code edit:
//   SOUQ_RETENTION_USER_GRACE_DAYS=30      a deleted account keeps its rows this long, then they go
//   SOUQ_RETENTION_HIDDEN_LISTING_DAYS=30  a hidden/rejected listing is removed after this long
//   SOUQ_RETENTION_MODERATION_DAYS=365     reports and violations are kept as a moderation record
//   SOUQ_RETENTION_AUDIT_DAYS=365          admin audit rows are kept this long
//
// Two different things are happening here and they must not be confused:
//   soft delete  - the row stays, `deleted_at` is set, and every read path must filter it out.
//   purge        - the row is actually removed, and only after its window has passed.
const DAY = 24 * 60 * 60 * 1000;

function days(name, fallback) {
  const raw = process.env[name];
  const n = Number(raw);
  if (raw === undefined || raw === '' || Number.isNaN(n) || n < 0) return fallback;
  return n;
}

export function retentionConfig() {
  return {
    userGraceDays: days('SOUQ_RETENTION_USER_GRACE_DAYS', 30),
    hiddenListingDays: days('SOUQ_RETENTION_HIDDEN_LISTING_DAYS', 30),
    moderationDays: days('SOUQ_RETENTION_MODERATION_DAYS', 365),
    auditDays: days('SOUQ_RETENTION_AUDIT_DAYS', 365),
  };
}

const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

// Mark an account deleted. The rows stay for the grace window; listings stop being visible at once
// because their status moves to 'deleted', which every read path already excludes.
export function softDeleteUser(db, userId, { now = Date.now(), config = retentionConfig() } = {}) {
  const at = iso(now);
  const tx = db.transaction(() => {
    const user = db.prepare('SELECT id FROM users WHERE id=? AND deleted_at IS NULL').get(userId);
    if (!user) return { ok: false, reason: 'not_found' };
    db.prepare('UPDATE users SET deleted_at=?, name=?, phone=? WHERE id=?')
      .run(at, 'مستخدم محذوف', `deleted:${userId}:${now}`, userId);
    const listings = db.prepare("UPDATE listings SET status='deleted', deleted_at=? WHERE user_id=? AND deleted_at IS NULL").run(at, userId);
    const sessions = db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
    const tokens = db.prepare('UPDATE refresh_tokens SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now, userId);
    return { ok: true, deleted_at: at, listings_hidden: listings.changes, sessions_ended: sessions.changes, tokens_revoked: tokens.changes, purge_after: iso(now + config.userGraceDays * DAY) };
  });
  return tx();
}

export function softDeleteListing(db, listingId, { now = Date.now(), config = retentionConfig() } = {}) {
  const at = iso(now);
  const r = db.prepare("UPDATE listings SET status='deleted', deleted_at=? WHERE id=? AND deleted_at IS NULL").run(at, listingId);
  if (!r.changes) return { ok: false, reason: 'not_found' };
  return { ok: true, deleted_at: at, purge_after: iso(now + config.hiddenListingDays * DAY) };
}

// Remove what has waited long enough. Returns counts so the caller (cron) can log them.
export function purge(db, { now = Date.now(), config = retentionConfig() } = {}) {
  const userCutoff = iso(now - config.userGraceDays * DAY);
  const listingCutoff = iso(now - config.hiddenListingDays * DAY);
  const moderationCutoff = iso(now - config.moderationDays * DAY);
  const auditCutoff = iso(now - config.auditDays * DAY);

  return db.transaction(() => {
    // Accounts past their grace window: this cascades to listings, offers, messages, devices,
    // refresh tokens, favourites and the rest (the foreign keys added in migration 3).
    const users = db.prepare('DELETE FROM users WHERE deleted_at IS NOT NULL AND deleted_at <= ?').run(userCutoff);
    // Listings hidden by moderation or by their owner, past their window.
    const listings = db.prepare("DELETE FROM listings WHERE deleted_at IS NOT NULL AND deleted_at <= ?").run(listingCutoff);
    // Moderation record: kept a year, then removed. Reports and violations of a deleted account stay
    // until this window passes, which is why they are not cascaded with the user.
    const reports = db.prepare('DELETE FROM reports WHERE created_at <= ?').run(moderationCutoff);
    const violations = db.prepare('DELETE FROM violations WHERE created_at <= ?').run(moderationCutoff);
    const audit = db.prepare('DELETE FROM audit_log WHERE created_at <= ?').run(auditCutoff);
    return {
      users: users.changes, listings: listings.changes, reports: reports.changes,
      violations: violations.changes, audit_log: audit.changes,
      cutoffs: { users: userCutoff, listings: listingCutoff, moderation: moderationCutoff, audit: auditCutoff },
    };
  })();
}

// The name a deleted account is shown under in conversations, so the other side keeps the thread but
// loses the identity.
export const DELETED_USER_LABEL = 'مستخدم محذوف';
