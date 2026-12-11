// «بروفايل البائع» and the rating that follows a closed deal. Every rule the screen needs is here, so the screen is
// layout and the decisions are testable.
import { ACTIVE_ADS, DEALS, DAYS, MONTHS, RATINGS, YEARS, countAr } from './arabic-count';
import type { Seller } from './api';

export const SELLER_TITLE = 'بروفايل البائع';
export const LOAD_ERROR = 'مش قادرين نحمّل البروفايل دلوقتي';
export const NOT_FOUND = 'المستخدم ده مش موجود';
export const BACK_LABEL = 'رجوع';
export const LISTINGS_HEAD = (n: number) => `إعلاناته النشطة (${n})`;
export const NO_LISTINGS = 'مفيش إعلانات نشطة دلوقتي';
export const RATINGS_HEAD = (n: number) => `آراء الناس (${n})`;
export const NO_RATINGS = 'لسه مفيش تقييمات';
export const NO_RATING_BADGE = 'لسه مفيش تقييمات';
export const DEALS_LABEL = (n: number) => countAr(n, DEALS);
export const ACTIVE_ADS_LABEL = (n: number) => countAr(n, ACTIVE_ADS);
export const MEMBER_SINCE = (t: string) => `عضو من ${t}`;
export const GOV_LABEL = (g: string) => g || '—';
export const TRUSTED_BADGE = 'موثوق';
export const VERIFIED_LABEL = 'موثّق';

// the rating sheet
export const RATE_OPEN_LABEL = '⭐ قيّم تعاملك مع البائع';
export const RATE_TITLE = '⭐ قيّم البائع';
export const RATE_YOURS = 'تقييمك';
export const RATE_COMMENT = 'كلمة عن التعامل (اختياري)';
export const RATE_SAVE = 'احفظ التقييم';
export const RATE_CANCEL = 'إلغاء';
export const RATE_THANKS = 'شكراً! تقييمك اتحفظ';
export const RATE_DUP = 'قيّمت البائع ده على الإعلان ده قبل كده';
export const RATE_NO_DEAL = 'التقييم بعد ما الصفقة تتقفل بس — مفيش صفقة مقفولة بينكم على الإعلان ده';
export const RATE_FAILED = 'مش قادرين نحفظ التقييم دلوقتي — جرّب تاني';
export const RATE_YOURS_ALREADY = (stars: number) => `تقييمك: ${starString(stars)}`;

export function sellerState(s: { fetching: boolean; error: string | null; summary: Seller | null }): 'loading' | 'error' | 'notfound' | 'ready' {
  if (s.error) return 'error';
  if (s.fetching) return 'loading';
  if (!s.summary) return 'notfound';
  return 'ready';
}

// The site fills the stars by rounding the average: 4.6 reads as five filled, 4.4 as four.
export function starString(stars: number | null | undefined): string {
  const n = typeof stars === 'number' && isFinite(stars) ? Math.round(stars) : 0;
  const full = Math.min(5, Math.max(0, n));
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

export function ratingCountText(avg: number | null, count: number): string {
  if (avg === null || avg === undefined) return NO_RATING_BADGE;
  return `${avg} (${countAr(count, RATINGS)})`;
}

// Bucketed activity and response speed, in the site's own words. Both are buckets on purpose: the server never
// sends a precise timestamp, so the app cannot leak one.
export function activityLabel(bucket: Seller['activity']): string {
  switch (bucket) {
    case 'online': return 'نشط الآن';
    case 'today': return 'نشط النهاردة';
    case 'week': return 'نشط الأسبوع ده';
    default: return '';
  }
}

export function responseLabel(bucket: Seller['response_bucket']): string {
  switch (bucket) {
    case 'fast': return 'بيرد بسرعة';
    case 'hours': return 'بيرد في خلال ساعات';
    case 'slow': return 'بيرد ببطء';
    default: return '';
  }
}

// «عضو من …» in Arabic, from the account's start date. Months under a year, then years.
export function memberSinceLabel(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') || String(iso).includes('T') ? '' : 'Z'));
  if (isNaN(d.getTime())) return '';
  const days = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (days < 0) return '';
  if (days < 1) return DAYS.zero;
  if (days < 30) return countAr(days, DAYS);
  const months = Math.floor(days / 30);
  if (months < 12) return countAr(months, MONTHS);
  return countAr(Math.floor(days / 365), YEARS);
}

// Can this person rate at all? The server's own `can_rate` says a closed deal exists; a signed-in viewer who is not
// the seller is the other half. A rating already given is shown instead of the button, so nobody taps into a 409.
export function canRateNow(s: { hasUser: boolean; canRate: boolean; myRating: { stars: number } | null }): boolean {
  if (!s.hasUser) return false;
  if (!s.canRate) return false;
  return !s.myRating;
}

// Every answer the server gives the rating sheet, in words. 401 is the sign-in wall, which the screen sends to login.
export function ratingError(status: number): string {
  if (status === 409) return RATE_DUP;
  if (status === 403) return RATE_NO_DEAL;
  return RATE_FAILED;
}

// The comment the server will keep: it trims to 500 characters itself, so the counter and the payload agree.
export function cleanComment(text: string): string {
  return (text || '').slice(0, 500);
}

export function commentCount(text: string): string {
  return `${cleanComment(text).length}/500`;
}

// A rating is 1..5 whole stars, default 5 like the site's sheet.
export function validStars(stars: number): boolean {
  return Number.isInteger(stars) && stars >= 1 && stars <= 5;
}

export function rateDisabled(s: { busy: boolean; stars: number }): boolean {
  return s.busy || !validStars(s.stars);
}
