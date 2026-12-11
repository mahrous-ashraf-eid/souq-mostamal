// Optional Meilisearch layer (typo-tolerant Arabic search). OFF unless MEILI_URL is set.
// SQLite stays the source of truth and the fallback: if Meilisearch is down or slow, search silently
// uses the built-in normalized-Arabic SQLite matcher. Uses only fetch; the key comes from env.
const URL_ = (process.env.MEILI_URL || '').replace(/\/$/, '');
const KEY = process.env.MEILI_KEY || '';
const INDEX = process.env.MEILI_INDEX || 'souq_listings';
export const meiliEnabled = () => !!URL_;

async function call(method, path, body, fetchImpl = fetch, timeoutMs = 1500) {
  const r = await fetchImpl(URL_ + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error('meili HTTP ' + r.status);
  return r.json();
}

export const toDoc = (l) => ({ id: l.id, title: l.title, description: String(l.description || '').slice(0, 1000), city: l.city || '', governorate: l.governorate || '' });

export async function setupIndex(fetchImpl = fetch) {
  await call('POST', '/indexes', { uid: INDEX, primaryKey: 'id' }, fetchImpl).catch(() => {}); // exists already
  return call('PATCH', `/indexes/${INDEX}/settings`, {
    searchableAttributes: ['title', 'description', 'city', 'governorate'],
    typoTolerance: { enabled: true, minWordSizeForTypos: { oneTypo: 3, twoTypos: 6 } },
  }, fetchImpl);
}
export const upsertListings = (rows, fetchImpl = fetch) => call('POST', `/indexes/${INDEX}/documents`, rows.map(toDoc), fetchImpl, 10000);
export const removeListing = (id, fetchImpl = fetch) => call('DELETE', `/indexes/${INDEX}/documents/${Number(id)}`, undefined, fetchImpl);

// ranked listing ids for a query, or null when Meilisearch is off/unreachable (caller falls back to SQLite)
export async function searchIds(q, limit = 200, fetchImpl = fetch) {
  if (!URL_) return null;
  try {
    const out = await call('POST', `/indexes/${INDEX}/search`, { q: String(q).slice(0, 100), limit: Math.min(limit, 1000), attributesToRetrieve: ['id'] }, fetchImpl);
    return Array.isArray(out.hits) ? out.hits.map((h) => Number(h.id)).filter(Number.isInteger) : null;
  } catch { return null; }
}
