// «تحقق الموبايل»: the code that turns the phone number on an account into a verified one. The rules and every
// sentence live here so the screen is layout, and so each answer the server can give is a tested mapping.
import { MINUTES, countAr } from './arabic-count';

export const VERIFY_TITLE = 'تحقق الموبايل';
export const VERIFY_CTA = 'وثّق رقمك';
export const VERIFY_HINT = 'التوثيق بيزوّد ثقة المشترين فيك';
export const VERIFY_DEMO_NOTE = 'نسخة تجريبية: في النسخة الحقيقية الكود بيتبعت في SMS — هنا بيظهرلك على الشاشة.';
export const VERIFY_DEMO_TAG = 'DEMO';
export const CODE_LABEL = 'اكتب الكود اللي ظهرلك';
export const CONFIRM_LABEL = 'تأكيد التوثيق';
export const CANCEL_LABEL = 'إلغاء';
export const OK_TEXT = 'تم توثيق رقمك ✔️';
export const BAD_CODE = 'الكود غلط — حاول تاني';
export const EXPIRED_CODE = 'الكود انتهى — اطلب كود جديد';
export const TOO_MANY = 'كودات كتير في وقت قصير — استنى شوية وجرّب تاني';
export const ALREADY_VERIFIED = 'رقمك موثّق بالفعل';
export const START_FAILED = 'مش قادرين نبعت الكود دلوقتي — جرّب تاني';
export const CONFIRM_FAILED = 'مش قادرين نتأكد من الكود دلوقتي — جرّب تاني';
export const VERIFIED_BADGE = 'موثّق ✔️';
// One word for each verification state, used by every screen that mentions it. Two spellings of the same state on
// one screen («متأكد» in the info row, «مش موثّق» in the row under it) is the thing this key exists to stop.
export const VERIFIED_WORD = 'موثّق';
export const UNVERIFIED_WORD = 'مش موثّق';

export function verifyLabel(verified: boolean | null | undefined): string {
  return verified ? VERIFIED_WORD : UNVERIFIED_WORD;
}
export const SIGNED_OUT_TEXT = 'سجل دخول الأول عشان توثّق رقمك';

// Which face the block shows. `verified` comes from the session's own user, so the badge and the button cannot
// disagree: once the server says verified, the CTA is gone.
export function verifyState(s: { hasUser: boolean; verified: boolean; started: boolean }): 'signed-out' | 'verified' | 'code' | 'start' {
  if (!s.hasUser) return 'signed-out';
  if (s.verified) return 'verified';
  return s.started ? 'code' : 'start';
}

// The code is exactly four digits - the server refuses anything else with a 400, so the button stays off until it
// could possibly be right.
export function cleanCode(text: string): string {
  return (text || '').replace(/\D/g, '').slice(0, 4);
}

export function codeComplete(code: string): boolean {
  return cleanCode(code).length === 4;
}

export function confirmDisabled(s: { code: string; busy: boolean }): boolean {
  return s.busy || !codeComplete(s.code);
}

// Every answer /api/me/verify/start can give.
export function startError(status: number): string {
  if (status === 409) return ALREADY_VERIFIED;
  if (status === 429) return TOO_MANY;
  return START_FAILED;
}

// And every answer /api/me/verify/confirm can give: 410 is an expired code, 400 a wrong one, 409 already verified,
// 429 too many tries in a minute.
export function confirmError(status: number): string {
  if (status === 409) return ALREADY_VERIFIED;
  if (status === 410) return EXPIRED_CODE;
  if (status === 429) return TOO_MANY;
  if (status === 400) return BAD_CODE;
  return CONFIRM_FAILED;
}

// «الكود صالح ١٠ دقايق» - the life the server sends back, in the same counted-noun form as everything else.
export function expiresText(seconds: number): string {
  const mins = Math.max(1, Math.round((Number(seconds) || 0) / 60));
  return `الكود صالح ${countAr(mins, MINUTES)}`;
}

// The number as it is shown back to its owner, so a person can see which line is being verified.
export function phoneShown(phone: string | null | undefined): string {
  return (phone || '').trim();
}
