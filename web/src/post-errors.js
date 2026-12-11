import { n as fmtNum } from './format.js';

// One table: what the server said -> what the person at the form reads.
//
// Why this file exists: Post.jsx caught every failure of POST /api/listings with
// `toast(t('post.toast.err'), true)` — «حصلت مشكلة» — while the server was saying exactly which field
// was wrong, how long to wait, or that the account was suspended. A general toast throws that away and
// leaves the person to guess which of eleven fields to re-read.
//
// So the mapping is a pure function with no React in it, and tests/post-errors.test.mjs drives every
// response shape in server/index.js through it. The form only renders the result: a summary, a message
// under each field, and focus on the first one.
export const FIELD_STEP = {
  category: 1, images: 1,
  listing_type: 2, title: 2, price: 2, donate_price: 2, condition: 2, attrs: 2,
  rent_period: 2, rent_min: 2, rent_max: 2, rent_deposit: 2,
  governorate: 3, city: 3,
};

const KNOWN_FIELDS = new Set(Object.keys(FIELD_STEP));

// The server's retry strings are written for whoever reads the log — «10 دقايق (رفع صور)»,
// «استنى دقيقة وجرّب تاني» — and the parenthetical is developer text that means nothing to the person
// waiting. Reduce it to the duration itself.
export function waitText(raw) {
  const cleaned = String(raw || '').replace(/\(.*?\)/g, ' ').replace(/استنى|وجرّب تاني|جرب تاني/g, ' ').replace(/\s+/g, ' ').trim();
  const hours = cleaned.match(/(\d+)?\s*ساع/);
  if (hours) return hours[1] && hours[1] !== '1' ? `${hours[1]} ساعات` : 'ساعة';
  const mins = cleaned.match(/(\d+)\s*(?:دقيق|دقايق|دقيقة)/);
  if (mins) return `${mins[1]} دقايق`;
  if (/دقيق/.test(cleaned)) return 'دقيقة';
  return cleaned || 'شوية';
}

const fieldItem = (field, extra = {}) => ({
  field,
  step: FIELD_STEP[field] || 2,
  key: KNOWN_FIELDS.has(field) ? `post.err.f.${field}` : 'post.err.f.other',
  vars: KNOWN_FIELDS.has(field) ? extra : { field, ...extra },
});

/**
 * translatePostError(status, body, flags) -> { kind, banner, items }
 *   flags: { offline } — the request never reached the server and the network is gone
 *   banner: { key, vars } | null  — the one line that explains the whole failure
 *   items:  [{ field, step, key, vars }] — one per field the person has to fix
 */
export function translatePostError(status, body, flags = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const code = String(b.error || '');

  // No HTTP response at all, and the network is the reason: that is not the server's answer, so it
  // cannot come from the body. api.js sets err.offline from navigator.onLine and passes it here.
  if (flags.offline) {
    return {
      kind: 'offline',
      banner: { key: 'post.err.offline', vars: {} },
      items: [{ field: 'images', step: 1, key: 'post.err.offline', vars: {} }],
    };
  }

  if (code === 'invalid fields' && Array.isArray(b.fields) && b.fields.length) {
    const items = b.fields.map((f) => fieldItem(String(f), { max: b.max }));
    const one = items.length === 1;
    return { kind: 'fields', banner: { key: one ? 'post.err.summary1' : 'post.err.summary', vars: { n: items.length } }, items };
  }

  if (code === 'invalid attrs') {
    return {
      kind: 'attrs',
      banner: { key: 'post.err.attrs', vars: { detail: String(b.detail || '') } },
      items: [{ field: 'attrs', step: 2, key: 'post.err.attrs', vars: { detail: String(b.detail || '') } }],
    };
  }

  // A HEIC photo is not a broken upload: the sentence has to tell the person how to fix it, not that
  // something went wrong. The server sends this code for the iPhone default format.
  if (code === 'heic_not_supported') {
    return { kind: 'heic', banner: { key: 'post.err.heic', vars: {} }, items: [{ field: 'images', step: 1, key: 'post.err.heic', vars: {} }] };
  }

  if (code === 'invalid image' || code === 'file too large') {
    const max = b.max_bytes ? Math.round(b.max_bytes / (1024 * 1024)) : 5;
    return {
      kind: 'image',
      banner: { key: 'post.err.image', vars: { max } },
      items: [{ field: 'images', step: 1, key: 'post.err.image', vars: { max } }],
    };
  }

  // Two limits the seller could not read before: the whole-request ceiling, and the JSON door refusing
  // the body before the app ever sees it. Both used to fall through to the generic banner with a code.
  if (code === 'request too large') {
    const mb = b.max_total_bytes ? Math.round(b.max_total_bytes / (1024 * 1024)) : 20;
    return {
      kind: 'image',
      banner: { key: 'post.err.requestTotal', vars: { max: mb } },
      items: [{ field: 'images', step: 1, key: 'post.err.requestTotal', vars: { max: mb } }],
    };
  }

  if (code === 'too many files') {
    return {
      kind: 'image',
      banner: { key: 'post.err.tooMany', vars: { max: Number(b.max_files || 2) } },
      items: [{ field: 'images', step: 1, key: 'post.err.tooMany', vars: { max: Number(b.max_files || 2) } }],
    };
  }

  if (code === 'queue_full' || code === 'server busy') {
    return {
      kind: 'rate',
      banner: { key: 'post.err.busy', vars: { retry: String(b.retry_after || 5) } },
      items: [{ field: 'images', step: 1, key: 'post.err.busy', vars: { retry: String(b.retry_after || 5) } }],
    };
  }

  if (code === 'bad_request') {
    return {
      kind: 'image',
      banner: { key: 'post.err.badRequest', vars: {} },
      items: [{ field: 'images', step: 1, key: 'post.err.badRequest', vars: {} }],
    };
  }

  if (code === 'storage quota reached') {
    const mb = (n) => Math.round(Number(n || 0) / (1024 * 1024));
    return {
      kind: 'quota',
      banner: { key: 'post.err.quota', vars: { used: mb(b.used_bytes), limit: mb(b.limit_bytes) } },
      items: [{ field: 'images', step: 1, key: 'post.err.quota', vars: { used: mb(b.used_bytes), limit: mb(b.limit_bytes) } }],
    };
  }

  if (code === 'rate limited') {
    return { kind: 'rate', banner: { key: 'post.err.rate', vars: { retry: waitText(b.retry) } }, items: [] };
  }

  if (code === 'publishing disabled' || code === 'publishing suspended') {
    const forever = code === 'publishing disabled' || !b.until;
    return { kind: 'blocked', banner: { key: forever ? 'post.err.blockedForever' : 'post.err.blocked', vars: { until: String(b.until || '') } }, items: [] };
  }

  // The symbolic-price guard answers four ways, each with its own field.
  if (code === 'verify your phone before posting a symbolic-price listing') {
    return { kind: 'symbolic', banner: { key: 'post.err.verify', vars: {} }, items: [fieldItem('verified')] };
  }
  if (code === 'this account is too new for a symbolic-price listing') {
    const vars = { days: String(b.days_left ?? '') };
    return { kind: 'symbolic', banner: { key: 'post.err.tooNew', vars }, items: [{ field: 'donate_price', step: 2, key: 'post.err.tooNew', vars }] };
  }
  if (code === 'symbolic listing limit reached') {
    const vars = { cap: String(b.cap ?? '') };
    return { kind: 'symbolic', banner: { key: 'post.err.cap', vars }, items: [{ field: 'donate_price', step: 2, key: 'post.err.cap', vars }] };
  }
  if (code === 'symbolic price is too high') {
    const vars = { max: fmtNum(b.max || 0, 'ar'), median: fmtNum(b.median || 0, 'ar') };
    return { kind: 'symbolic', banner: { key: 'post.err.symbolic', vars }, items: [{ field: 'donate_price', step: 2, key: 'post.err.symbolic', vars }] };
  }

  // Anything the server adds later still names itself instead of becoming «حصلت مشكلة».
  return {
    kind: 'unknown',
    banner: { key: 'post.err.generic', vars: { detail: code ? `${code}${status ? ` (${status})` : ''}` : `HTTP ${status}` } },
    items: [],
  };
}
