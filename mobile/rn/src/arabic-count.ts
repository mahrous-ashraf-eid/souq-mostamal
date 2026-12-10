// Arabic counted nouns, in one place. Arabic does not glue a number to a noun: the shape of the noun changes with
// the count - zero, one, two (dual), three to ten (plural), and eleven and up (back to the singular). Writing
// `${n} إعلان` everywhere gives "3 إعلان" and "0 إعلان", which reads wrong to anyone who speaks the language.
//
// Each entry is a full phrase so the gender agreement and the adjective ride along: «إعلان واحد نشط»,
// «مشاهدتين», «%n عمليات مكتملة». `%n` is where the number goes.

export type CountForms = {
  zero: string;  // 0 - usually a sentence, because "0 ads" is not how Arabic says it
  one: string;   // 1 - singular
  two: string;   // 2 - the dual, which has no number in it
  few: string;   // 3..10 - plural, number in front
  many: string;  // 11 and up - back to the singular
};

export function countAr(n: number, forms: CountForms): string {
  // a number that arrived as a string (a query param, a JSON field) still counts
  const num = typeof n === 'number' ? n : Number(n);
  const v = Math.abs(Math.trunc(Number.isFinite(num) ? num : 0));
  if (v === 0) return forms.zero;
  if (v === 1) return forms.one;
  if (v === 2) return forms.two;
  if (v <= 10) return forms.few.split('%n').join(String(v));
  return forms.many.split('%n').join(String(v));
}

export const ADS: CountForms = {
  zero: 'مفيش إعلانات',
  one: 'إعلان واحد',
  two: 'إعلانين',
  few: '%n إعلانات',
  many: '%n إعلان',
};

export const ACTIVE_ADS: CountForms = {
  zero: 'مفيش إعلانات نشطة',
  one: 'إعلان واحد نشط',
  two: 'إعلانين نشطين',
  few: '%n إعلانات نشطة',
  many: '%n إعلان نشط',
};

export const VIEWS: CountForms = {
  zero: 'لسه مفيش مشاهدات',
  one: 'مشاهدة واحدة',
  two: 'مشاهدتين',
  few: '%n مشاهدات',
  many: '%n مشاهدة',
};

export const RATINGS: CountForms = {
  zero: 'لسه مفيش تقييمات',
  one: 'تقييم واحد',
  two: 'تقييمين',
  few: '%n تقييمات',
  many: '%n تقييم',
};

export const DEALS: CountForms = {
  zero: 'مفيش صفقات مكتملة',
  one: 'عملية واحدة مكتملة',
  two: 'عمليتين مكتملتين',
  few: '%n عمليات مكتملة',
  many: '%n عملية مكتملة',
};

export const DAYS: CountForms = {
  zero: 'النهاردة',
  one: 'يوم واحد',
  two: 'يومين',
  few: '%n أيام',
  many: '%n يوم',
};

export const MONTHS: CountForms = {
  zero: 'شهر واحد',
  one: 'شهر واحد',
  two: 'شهرين',
  few: '%n شهور',
  many: '%n شهر',
};

export const YEARS: CountForms = {
  zero: 'سنة واحدة',
  one: 'سنة واحدة',
  two: 'سنتين',
  few: '%n سنين',
  many: '%n سنة',
};

export const MINUTES: CountForms = {
  zero: 'أقل من دقيقة',
  one: 'دقيقة واحدة',
  two: 'دقيقتين',
  few: '%n دقايق',
  many: '%n دقيقة',
};

export const HOURS: CountForms = {
  zero: 'أقل من ساعة',
  one: 'ساعة واحدة',
  two: 'ساعتين',
  few: '%n ساعات',
  many: '%n ساعة',
};

export const MESSAGES: CountForms = {
  zero: 'مفيش رسايل',
  one: 'رسالة واحدة',
  two: 'رسالتين',
  few: '%n رسايل',
  many: '%n رسالة',
};

export const WANTED: CountForms = {
  zero: 'مفيش طلبات',
  one: 'طلب واحد',
  two: 'طلبين',
  few: '%n طلبات',
  many: '%n طلب',
};

export const OFFERS: CountForms = {
  zero: 'مفيش عروض',
  one: 'عرض واحد',
  two: 'عرضين',
  few: '%n عروض',
  many: '%n عرض',
};
