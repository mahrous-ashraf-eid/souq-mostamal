import { DAYS, HOURS, MINUTES, countAr } from './arabic-count';
// «الإشعارات»: what the screen decides, kept out of the screen so it can be tested without a renderer.
// Every sentence here is the site's own wording (web/src/i18n.jsx: nt.* and nf.*), and every rule is the site's
// rule (web/src/pages/Notifications.jsx): the same four filters, the same four preference groups, the same icons.
import type { AppNotification, NotificationPrefs } from './api';

export const NOTIFICATIONS_TITLE = 'الإشعارات';
export const EMPTY_TEXT = 'مفيش إشعارات لسه — هتوصلك هنا لما حد يكلمك أو يقدم عرض';
export const OPEN_LABEL = 'افتح';
export const PREFS_LABEL = 'إعدادات الإشعارات';
export const PREFS_HINT = 'اقفل اللي مش عايزه — بيتحفظ على حسابك، مش على الجهاز.';
export const PREFS_ALWAYS_ON = 'إشعارات الأمان والمراجعة بتوصل دايمًا ومش بتتقفل.';
export const PREFS_ERROR = 'ماتحفظش، جرّب تاني';
export const LOAD_ERROR = 'مش قادرين نجيب الإشعارات دلوقتي — جرّب تاني';
export const SIGNED_OUT_TEXT = 'سجل دخول الأول عشان تشوف إشعاراتك';

// One icon per kind. The site draws emoji here; the app draws the icon set it uses everywhere, because the
// Arabic UI font has no emoji glyphs and the web build showed an empty box for 💬 and 🤝. A kind the app has
// never heard of still gets the bell rather than nothing.
const KIND_ICON: Record<string, string> = {
  message: 'chatbubble-ellipses-outline',
  offer: 'hand-left-outline',
  deal: 'checkmark-done-outline',
  report: 'flag-outline',
  moderation: 'shield-outline',
  wanted: 'megaphone-outline',
  saved_search: 'bookmark-outline',
  price_drop: 'trending-down-outline',
  info: 'notifications-outline',
};
export const notificationIcon = (kind: string): string => KIND_ICON[kind] || 'notifications-outline';

export type NotificationFilter = 'all' | 'messages' | 'offers' | 'alerts';

// Same four chips and the same grouping as the site: offers include a closed deal and a wanted match, alerts
// include a saved-search hit and a price drop.
export const NOTIFICATION_FILTERS: { key: NotificationFilter; label: string; kinds: string[] | null }[] = [
  { key: 'all', label: 'الكل', kinds: null },
  { key: 'messages', label: 'رسايل', kinds: ['message'] },
  { key: 'offers', label: 'عروض', kinds: ['offer', 'deal', 'wanted'] },
  { key: 'alerts', label: 'تنبيهات', kinds: ['saved_search', 'price_drop'] },
];

export function filterNotifications(list: AppNotification[], filter: NotificationFilter): AppNotification[] {
  const f = NOTIFICATION_FILTERS.find((x) => x.key === filter);
  if (!f || !f.kinds) return list;
  return list.filter((n) => f.kinds!.includes(n.kind));
}

// The four groups the server accepts, with the site's label and hint for each.
export const PREF_GROUPS: { key: keyof NotificationPrefs; label: string; hint: string }[] = [
  { key: 'messages', label: 'الرسايل', hint: 'رسالة جديدة من مشتري أو بائع' },
  { key: 'offers', label: 'العروض', hint: 'عرض سعر، قبول، رفض، أو طلب إيجار' },
  { key: 'search_alerts', label: 'تنبيهات البحث', hint: 'إعلان جديد بيساوي بحث محفوظ أو طلب «اطلبها»' },
  { key: 'listing_updates', label: 'تحديثات إعلاناتك', hint: 'إعلانك قدم، إيجار خلص، أو مراجعة إدارية' },
];

// The site's own sentence when a preference does not save; anything else keeps it too, because the site shows one
// sentence for every failure here.
export function prefsError(): string {
  return PREFS_ERROR;
}

// The server writes web paths into `link` (`/my/offers`, `/listing/12`, `/chat/3`, `/my/rentals`). The app has a
// route for most of them and none for the rest, and a dead button is worse than no button: an unmapped link
// answers null and the row draws without one.
export function appRouteForLink(link: string | null): string | null {
  if (!link) return null;
  const clean = link.replace(/^#/, '');
  if (clean === '/my/offers') return '/offers';
  if (clean === '/my/listings' || clean === '/my/rentals') return '/my-listings';
  if (/^\/listing\/\d+$/.test(clean)) return clean;
  if (/^\/chat\/\d+$/.test(clean)) return clean;
  return null;
}

// The site's relative time (web/src/format.js `ago`), in its Arabic words. The server stores UTC as
// `YYYY-MM-DD HH:MM:SS` with no zone: read as local time, a minute-old notification says «من 4 ساعة» in Cairo.
export function timeAgoAr(iso: string | null, now: number = Date.now()): string {
  if (!iso) return '';
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.replace(' ', 'T')}Z`;
  const t = Date.parse(normalized);
  if (!Number.isFinite(t)) return '';
  const s = (now - t) / 1000;
  if (s < 60) return 'دلوقتي';
  if (s < 3600) return `من ${countAr(Math.floor(s / 60), MINUTES)}`;
  if (s < 86400) return `من ${countAr(Math.floor(s / 3600), HOURS)}`;
  if (s < 86400 * 30) return `من ${countAr(Math.floor(s / 86400), DAYS)}`;
  const d = new Date(t);
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;
}

// The number the badge shows. Zero means no badge at all, and past 99 the site's count would stretch the tab.
export function unreadBadge(unread: number): string | null {
  const n = Math.floor(Number(unread) || 0);
  if (n <= 0) return null;
  return n > 99 ? '99+' : String(n);
}

export type NotificationsState = 'loading' | 'unverified' | 'signed-out' | 'error' | 'empty' | 'list';

export function notificationsState(s: {
  ready: boolean;
  fetching: boolean;
  hasUser: boolean;
  unverified: boolean;
  stale: boolean;
  error: string | null;
  count: number;
}): NotificationsState {
  if (!s.ready || s.fetching) return 'loading';
  if (!s.hasUser) return s.unverified ? 'unverified' : 'signed-out';
  // a lost verification hides the rows even when the previous answer is still in memory
  if (s.unverified || s.stale) return 'unverified';
  if (s.error) return 'error';
  if (s.count === 0) return 'empty';
  return 'list';
}
