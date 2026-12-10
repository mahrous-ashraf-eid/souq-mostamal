// What «إعلاناتي» shows for one ad, and which of the six moves it gets. Kept out of the screen so the rules can
// be checked without a renderer: the screen paints these answers and nothing else decides them.
//
// It mirrors web/src/pages/My.jsx (MyListings): the same six actions, the same conditions on each, the same
// sentences when the server says no. The one difference is presentation - the site renders one table with a
// status column, and the app splits the same rows into نشط / تم البيع / مقفول sections.
import type { Listing } from './api';

export type MyListingAction = 'edit' | 'sold' | 'repost' | 'feature' | 'duplicate' | 'delete';

export type MyListingActionRow = {
  key: MyListingAction;
  label: string;
  tone: 'ghost' | 'primary' | 'danger';
};

// The site's own Arabic words for a listing status (web/src/i18n.jsx STATUS_AR), so the pill reads the same.
export const LISTING_STATUS_AR: Record<string, string> = {
  active: 'نشط',
  sold: 'اتباع',
  reserved: 'محجوز',
  hidden: 'مخفي',
  rejected: 'مرفوض',
  pending: 'قيد المراجعة',
};

export const listingStatusLabel = (status: string): string => LISTING_STATUS_AR[status] || status;

export type GroupKey = 'active' | 'sold' | 'closed';

export const GROUP_TITLES: Record<GroupKey, string> = {
  active: 'نشط',
  sold: 'تم البيع',
  closed: 'مقفول',
};

export function groupOf(l: Listing): GroupKey {
  if (l.status === 'active') return 'active';
  if (l.status === 'sold') return 'sold';
  return 'closed';
}

export type MyListingsGroup = { key: GroupKey; title: string; rows: Listing[] };

// Only the groups that have rows, in a fixed order, so an empty section never shows as a blank header.
export function groupMyListings(listings: Listing[]): MyListingsGroup[] {
  const order: GroupKey[] = ['active', 'sold', 'closed'];
  return order
    .map((key) => ({ key, title: GROUP_TITLES[key], rows: listings.filter((l) => groupOf(l) === key) }))
    .filter((g) => g.rows.length > 0);
}

// The six moves, and exactly when each one exists - the site's own conditions:
//   edit       always (the site links the row to the edit form)
//   sold       only while the ad is active
//   repost     only after it is sold
//   feature    only while active and not already featured
//   duplicate  always
//   delete     always, with a confirmation
export function listingActions(l: Listing): MyListingActionRow[] {
  const out: MyListingActionRow[] = [{ key: 'edit', label: 'تعديل', tone: 'ghost' }];
  if (l.status === 'active') out.push({ key: 'sold', label: 'اتباع', tone: 'primary' });
  if (l.status === 'sold') out.push({ key: 'repost', label: 'إعادة نشر', tone: 'primary' });
  if (l.status === 'active' && !l.featured) out.push({ key: 'feature', label: 'تمييز', tone: 'ghost' });
  out.push({ key: 'duplicate', label: 'انسخ', tone: 'ghost' });
  out.push({ key: 'delete', label: 'احذف', tone: 'danger' });
  return out;
}

// The cycle the page is looking at, sent with sold and repost. The listing card carries it as `sale_cycle`; a
// listing from an older server build has none, and null is exactly what "not tracked" means there.
export function expectedCycle(l: Listing & { sale_cycle?: number | null }): number | null {
  const c = l.sale_cycle;
  return c === undefined || c === null ? null : Number(c);
}

// A server answer, in the sentence the site shows for it (web/src/i18n.jsx my.*).
export function listingActionError(e: { status?: number; code?: string; already?: boolean }): string {
  if (e.already) return 'الإعلان ده متسجل «اتباع» بالفعل';
  if (e.status === 404) return 'الإعلان ده اتحذف — مش موجود دلوقتي';
  if (e.code === 'already sold') return 'الإعلان ده متسجل «اتباع» بالفعل';
  if (e.status === 409) return 'الصفحة دي قديمة — الإعلان اتغيّر من تاب تاني. حدّث الصفحة وجرّب تاني';
  if (e.code === 'under moderation') return 'الإعلان ده تحت المراجعة، مش هينفع يتسجل اتباع دلوقتي';
  // status 0 is the app's own "the request never got an answer" (see ApiError in api.ts): a network drop.
  if (e.status === 0) return 'مش قادرين نوصل بالسيرفر دلوقتي — جرّب تاني';
  if (e.status === 401) return 'سجل دخول تاني عشان تكمّل';
  return 'حصل خطأ، جرّب تاني';
}

// What the operation that just finished should say. Kept here with the errors so a screen cannot invent a
// success it did not get.
export const ACTION_DONE: Record<Exclude<MyListingAction, 'edit' | 'delete'>, string> = {
  sold: 'اتعلم كـ «اتباع»',
  repost: 'الإعلان رجع نشط',
  feature: 'بقى مميز ⭐ (تجريبي)',
  duplicate: 'اتنسخ! عدّل اللي تحبه وانشر',
};

export const DELETED_TEXT = 'اتمسح';

// Which of the screen's states is showing. Same shape as the offers screen: nothing private is on screen while
// the session is unverified, and a stale session is not a signed-out one.
export type MyListingsState = 'loading' | 'unverified' | 'signed-out' | 'error' | 'empty' | 'list';

export function myListingsState(s: {
  ready: boolean;
  fetching: boolean;
  hasUser: boolean;
  unverified: boolean;
  stale: boolean;
  error: string | null;
  count: number;
}): MyListingsState {
  if (!s.ready || s.fetching) return 'loading';
  if (!s.hasUser && s.unverified) return 'unverified';
  if (s.stale) return 'unverified';
  if (!s.hasUser) return 'signed-out';
  if (s.error) return 'error';
  if (s.count === 0) return 'empty';
  return 'list';
}
