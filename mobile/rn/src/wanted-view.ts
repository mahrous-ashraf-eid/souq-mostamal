// «اطلبها»: the reverse marketplace. A buyer says what they want and with what budget; a seller answers with one of
// their own active ads. Every sentence and every rule lives here, so the screen is layout and each server answer has
// a tested wording.
import { WANTED, countAr } from './arabic-count';
import { formatAmount } from './offers-view';
import type { WantedPost } from './api';

export const WANTED_TITLE = '🎯 اطلبها';
export const WANTED_SUBTITLE = 'قول الناس محتاج إيه';
export const POST_CTA = '+ انشر طلب';
export const INTRO_TEXT = 'العكس من الإعلانات العادية: هنا المشتري بيقول إيه اللي بيدور عليه وبميزانية قد إيه، والبياعين بيعرضوا عليه إعلاناتهم.';
export const EMPTY_TEXT = 'مفيش طلبات لسه. كن أول واحد';
export const LOAD_ERROR = 'مش قادرين نجيب الطلبات دلوقتي';
export const SIGNED_OUT_TEXT = 'سجل دخول الأول عشان تنشر طلب أو تعرض إعلانك';
export const OWN_POST = 'ده طلبك إنت 😄';
export const BUDGET_ANY = 'من غير سقف';
export const OPEN_LABEL = 'مفتوح';
export const CLOSED_LABEL = 'اتقفل';
export const OFFER_CTA = '📦 اعرض عليه إعلانك';
export const OFFER_TITLE = (title: string) => `📦 اعرض إعلان على «${title}»`;
export const OFFER_NONE = 'ماعندكش إعلانات نشطة. انشر إعلان الأول وبعدين اعرضه هنا.';
export const OFFER_SEND = 'اعرض ده';
export const OFFER_SENT = 'عرضك وصل لصاحب الطلب ✅';
export const OFFER_FAILED = 'مش قادرين نبعت العرض دلوقتي. جرّب تاني';
export const OFFER_GONE = 'الطلب ده اتقفل أو اتشال. مش هينفع تعرض عليه';
export const OFFER_NOT_YOURS = 'الإعلان ده مش بتاعك';
export const OFFER_NOT_ACTIVE = 'الإعلان ده مش نشط دلوقتي. اختار إعلان تاني';

// the post sheet
export const FORM_TITLE = '🎯 انشر طلب: محتاج إيه؟';
export const F_TITLE = 'عنوان الطلب *';
export const F_TITLE_PH = 'مثال: مطلوب لابتوب للشغل';
export const F_CAT = 'القسم *';
export const F_CAT_PH = 'اختار القسم';
export const F_BUDGET = 'أقصى ميزانية بالجنيه (اختياري)';
export const F_BUDGET_PH = '0 = من غير سقف';
export const F_GOV = 'المحافظة';
export const F_GOV_ANY = 'أي محافظة';
export const F_DESC = 'تفاصيل';
export const F_DESC_PH = 'المواصفات اللي بتدور عليها...';
export const F_SUBMIT = 'انشر الطلب';
export const F_CANCEL = 'إلغاء';
export const POSTED = 'طلبك اتنشر 🎯. البياعين هيقدموا عروضهم';
export const POST_CHECK = 'راجع البيانات: العنوان ٣ حروف على الأقل والقسم مطلوب';
export const POST_FAILED = 'مش قادرين ننشر الطلب دلوقتي. جرّب تاني';
export const CLOSE_FAILED = 'مش قادرين نغيّر حالة الطلب دلوقتي';
export const DELETE_FAILED = 'مش قادرين نمسح الطلب دلوقتي';
export const DELETE_ASK = 'تمسح الطلب ده نهائياً؟';
export const DELETE_YES = 'امسح';
export const CLOSE_CTA = 'اقفل الطلب';
export const REOPEN_CTA = 'افتحه تاني';

export type WantedState = 'loading' | 'error' | 'empty' | 'list';

export function wantedState(s: { fetching: boolean; error: string | null; count: number }): WantedState {
  if (s.error) return 'error';
  if (s.fetching) return 'loading';
  return s.count === 0 ? 'empty' : 'list';
}

// The budget is money: formatted the same way a price is, and "no ceiling" is a sentence rather than «0 ج.م».
export function budgetText(maxBudget: number | null | undefined): string {
  const n = Number(maxBudget) || 0;
  return n > 0 ? `ميزانية لحد ${formatAmount(n)}` : BUDGET_ANY;
}

// Who may answer a post: a signed-in person who is not the one who posted it. The server enforces the same rule;
// hiding the button keeps people from tapping into a refusal the app could have predicted.
export function canOffer(s: { hasUser: boolean; userId: number | null | undefined; postUserId: number }): boolean {
  if (!s.hasUser || !s.userId) return false;
  return s.userId !== s.postUserId;
}

// The post form can be sent when it has a title of three characters and a category - the same two rules the server
// checks first.
export function postReady(s: { title: string; categoryId: string | number | null }): boolean {
  return (s.title || '').trim().length >= 3 && !!Number(s.categoryId);
}

// The budget field takes digits only; empty means "no ceiling" (the server stores 0).
export function cleanBudget(text: string): string {
  return (text || '').replace(/[^\d]/g, '').slice(0, 9);
}

export function budgetValue(text: string): number {
  const n = Number(cleanBudget(text));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

// How many posts the list holds, in the app's counted-noun form.
export function postsCount(n: number): string {
  return countAr(n, WANTED);
}

// Every answer POST /api/wanted can give.
export function postError(status: number): string {
  if (status === 400) return POST_CHECK;
  if (status === 401) return SIGNED_OUT_TEXT;
  return POST_FAILED;
}

// And every answer POST /api/wanted/:id/offer can give: 404 the post is gone or closed, 403 the listing is not
// yours, 400 the listing is not active.
export function offerError(status: number): string {
  if (status === 404) return OFFER_GONE;
  if (status === 403) return OFFER_NOT_YOURS;
  if (status === 400) return OFFER_NOT_ACTIVE;
  if (status === 401) return SIGNED_OUT_TEXT;
  return OFFER_FAILED;
}

// Closing is a toggle on the server: the button says what it will do next.
export function closeLabel(status: WantedPost['status']): string {
  return status === 'open' ? CLOSE_CTA : REOPEN_CTA;
}

export function statusWord(status: WantedPost['status']): string {
  return status === 'open' ? OPEN_LABEL : CLOSED_LABEL;
}
