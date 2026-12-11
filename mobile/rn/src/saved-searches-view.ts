// «بحوث محفوظة»: the list of saved searches, and the two-way trip between a saved query and the browse screen.
// The site stores a search as `{label, query}` where `query` is the browse filter object; the app has to be able to
// (a) build that object from its own filters and (b) fill its filters back from one, or «شغّل البحث» would open an
// unfiltered browse and quietly lie about what it ran.
import type { Query } from './api';

export const SEARCHES_TITLE = 'بحوث محفوظة';
export const EMPTY_TEXT = 'احفظ أي بحث من صفحة التصفح وهيظهر هنا';
export const NOTE_TEXT = 'إشعارات لحظية جوه المنصة أول ما ينزل إعلان يطابق أي بحث محفوظ';
export const RUN_LABEL = 'شغّل البحث';
export const DELETE_LABEL = 'امسح البحث';
export const SAVE_LABEL = 'احفظ البحث';
export const SAVE_LABEL_HINT = 'الاسم اللي هتشوفه بعدين — زي «تليفزيونات القاهرة».';
export const SAVED_TEXT = 'البحث اتحفظ';
export const SAVE_FAILED = 'البحث ماتحفظش — جرّب تاني';
export const DELETE_FAILED = 'البحث مامسحش — جرّب تاني';
export const LOAD_ERROR = 'مش قادرين نجيب البحوث المحفوظة دلوقتي — جرّب تاني';
export const SIGNED_OUT_TEXT_FALLBACK = 'سجل دخول الأول عشان تلاقي بحوثك المحفوظة';

export type SavedSearch = { id: number; label: string; query: string; created_at: string };

// What the app can hold in its filters. Anything else the site saved (`condition`, `min`, `max`, `type`, `attr_*`)
// is dropped here rather than pretended: the browse screen has no control for it, so carrying it would change the
// results with nothing on screen to explain why.
export type SavedQuery = { q?: string; category?: number; governorate?: string; sort?: string };

export function queryToSaved(f: { q?: string; category?: number | null; governorate?: string | null; sort?: string }): SavedQuery {
  const out: SavedQuery = {};
  if (f.q && f.q.trim()) out.q = f.q.trim();
  if (f.category) out.category = Number(f.category);
  if (f.governorate) out.governorate = String(f.governorate);
  if (f.sort && f.sort !== 'newest') out.sort = String(f.sort);
  return out;
}

// The route a saved search opens. Same key names the server's query string uses, so the browse screen's own
// `Query` type reads it without a translation table.
export function savedToRoute(query: string): string {
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(query || '{}') || {}; } catch { parsed = {}; }
  const params = new URLSearchParams();
  for (const key of ['q', 'category', 'governorate', 'sort']) {
    const v = parsed[key];
    if (v !== undefined && v !== null && String(v) !== '' && String(v) !== 'newest') params.set(key, String(v));
  }
  const qs = params.toString();
  return `/browse${qs ? `?${qs}` : ''}`;
}

// The other direction: a route's params back into filters the screen can hold.
export function routeToQuery(params: Record<string, string | undefined>): Query {
  const out: Query = {};
  const q = (params.q || '').trim();
  if (q) out.q = q;
  const cat = Number(params.category);
  if (params.category && Number.isFinite(cat) && cat > 0) out.category = cat;
  if (params.governorate) out.governorate = String(params.governorate);
  const sort = params.sort;
  if (sort === 'price_asc' || sort === 'price_desc' || sort === 'views' || sort === 'newest') out.sort = sort;
  return out;
}

// A saved search with nothing in it would match the whole market; the site lets it through, and running it is the
// same as opening browse, which is honest. What it must not do is look like a filter that was applied.
export function savedIsEmpty(query: string): boolean {
  return Object.keys(queryToSaved(JSON.parse(query || '{}') || {})).length === 0;
}

export type SearchesState = 'loading' | 'unverified' | 'signed-out' | 'error' | 'empty' | 'list';

export function searchesState(s: {
  ready: boolean;
  fetching: boolean;
  hasUser: boolean;
  unverified: boolean;
  stale: boolean;
  error: string | null;
  count: number;
}): SearchesState {
  if (!s.ready || s.fetching) return 'loading';
  if (!s.hasUser) return s.unverified ? 'unverified' : 'signed-out';
  if (s.unverified || s.stale) return 'unverified';
  if (s.error) return 'error';
  if (s.count === 0) return 'empty';
  return 'list';
}

export function withoutSearch(list: SavedSearch[], id: number): SavedSearch[] {
  return list.filter((s) => s.id !== id);
}

export const savedAtLabel = (when: string): string => (when ? `اتحفظ ${when}` : '');
