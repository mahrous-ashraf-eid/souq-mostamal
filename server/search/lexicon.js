// Search helpers: Arabic/Franco/English synonym groups and typo tolerance. Own code, no external service.
// Every word is compared in its normalized form (see normAr in index.js).
const GROUPS = [
  ['ايفون', 'iphone', 'ايفونات', 'apple phone'],
  ['موبايل', 'تليفون', 'تيليفون', 'تلفون', 'جوال', 'هاتف', 'mobile', 'phone', 'smartphone', 'محمول'],
  ['سامسونج', 'samsung', 'جالاكسي', 'galaxy'],
  ['لابتوب', 'لاب توب', 'laptop', 'notebook', 'لاب'],
  ['كمبيوتر', 'كومبيوتر', 'pc', 'computer', 'desktop'],
  ['تلفزيون', 'تليفزيون', 'تلفاز', 'شاشه', 'tv', 'television'],
  ['ثلاجه', 'تلاجه', 'فريجر', 'refrigerator', 'fridge'],
  ['غساله', 'washing machine', 'washer'],
  ['تكييف', 'مكيف', 'اير كونديشن', 'ac', 'air conditioner'],
  ['عربيه', 'سياره', 'car', 'اوتومبيل'],
  ['موتوسيكل', 'موتسيكل', 'دراجه ناريه', 'motorcycle', 'موتور'],
  ['عجله', 'دراجه', 'بسكليته', 'bicycle', 'bike'],
  ['شقه', 'apartment', 'flat', 'وحده سكنيه'],
  ['انتريه', 'صالون', 'غرفه معيشه'],
  ['كنبه', 'كنب', 'اريكه', 'sofa', 'couch'],
  ['دولاب', 'خزانه', 'wardrobe', 'closet'],
  ['سرير', 'بيد', 'bed'],
  ['بلايستيشن', 'playstation', 'ps5', 'ps4', 'سوني'],
  ['كاميرا', 'camera', 'كاميره'],
  ['سماعه', 'سماعات', 'headphone', 'headphones', 'earbuds', 'ايربودز'],
  ['ساعه', 'watch', 'smartwatch', 'ساعه ذكيه'],
];
const IDX = new Map();
export function buildLexicon(norm) {
  IDX.clear();
  for (const g of GROUPS) {
    const n = g.map(norm);
    for (const w of n) { if (!w.includes(' ')) IDX.set(w, n.filter(x => !x.includes(' '))); }
  }
}
export function expand(token) { return IDX.get(token) || [token]; }

// Arabic-Indic and Persian digits -> ASCII, so ٣٠٠٠ matches 3000
export function asciiDigits(s) {
  return String(s || '').replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0));
}

export function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= n; j++) { const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); cur.push(v); if (v < best) best = v; }
    if (best > max) return max + 1; prev = cur;
  }
  return prev[n];
}
// closest vocabulary word within the allowed distance, preferring the most frequent
export function closest(word, vocab) {
  const max = word.length >= 7 ? 2 : word.length >= 4 ? 1 : 0;
  if (!max) return null;
  let best = null;
  for (const [w, c] of vocab) { if (w === word) return null; const d = lev(word, w, max); if (d <= max && (!best || d < best.d || (d === best.d && c > best.c))) best = { w, d, c }; }
  return best ? best.w : null;
}
