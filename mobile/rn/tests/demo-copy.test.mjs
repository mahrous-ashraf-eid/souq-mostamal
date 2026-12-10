// Demo copy is shipped to every person who opens the app, so its Arabic is read as the product's own writing. This
// scans the seeded strings for the misspellings people actually make in Egyptian listings, and fails the build if one
// comes back. The list is words, not a spell checker: each entry is a spelling that is wrong in every context here.
//
//   node tests/demo-copy.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.resolve(HERE, '..', '..', '..', 'server', 'seed.js');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

// The right spelling of «inch» is بوصة; «بوضة» is what a keyboard produces when ص and ض are swapped.
const WRONG = [
  ['بوضة', 'بوصة'],
  ['شاشه', 'شاشة'],
  ['مستعمله', 'مستعملة'],
  ['ثلاجه', 'تلاجة'],
  ['غساله', 'غسالة'],
  ['بطاريه', 'بطارية'],
  ['كاميره', 'كاميرا'],
  ['جديده', 'جديدة'],
  ['عربيه', 'عربية'],
  ['دراجه', 'دراجة'],
  ['اوتوماتيك', 'أوتوماتيك'],
  ['لابتوب مستعملة', 'لابتوب مستعمل'],
];

const src = fs.readFileSync(SEED, 'utf8');
ok('the seed file is there', src.length > 1000, String(src.length));

for (const [bad, good] of WRONG) {
  const hit = src.includes(bad);
  ok(`the demo copy never writes «${bad}» (it is «${good}»)`, !hit, hit ? `found «${bad}» in seed.js` : '');
}

// Every Arabic string in the seed is trimmed and has no doubled space - the same class of copy slip.
const arabic = [...src.matchAll(/'([^'\n]*[\u0600-\u06FF][^'\n]*)'/g)].map((m) => m[1]);
ok('the seed carries Arabic copy to check', arabic.length > 40, String(arabic.length));
const doubled = arabic.filter((s) => /  /.test(s));
ok('no demo string has a doubled space', doubled.length === 0, JSON.stringify(doubled.slice(0, 3)));
const padded = arabic.filter((s) => s !== s.trim());
ok('no demo string starts or ends with a space', padded.length === 0, JSON.stringify(padded.slice(0, 3)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
