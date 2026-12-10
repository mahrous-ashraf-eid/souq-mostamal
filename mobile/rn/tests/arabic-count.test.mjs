// Arabic counted nouns, through src/arabic-count.ts - and a sweep over the app's source so a new screen cannot go
// back to gluing a number onto a noun.
//
//   node tests/arabic-count.test.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };
const eq = (n, got, want) => ok(n, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-app-count-'));
const tsc = spawnSync('npx', ['tsc', path.join(APP_DIR, 'src', 'arabic-count.ts'),
  '--outDir', out, '--module', 'esnext', '--target', 'es2020', '--skipLibCheck', '--moduleResolution', 'bundler', '--ignoreConfig'],
{ cwd: APP_DIR, encoding: 'utf8' });
if (!fs.existsSync(path.join(out, 'arabic-count.js'))) {
  console.log('FAIL the module did not compile');
  console.log(tsc.stdout || '', tsc.stderr || '');
  process.exit(1);
}
const m = await import(path.join(out, 'arabic-count.js'));
const c = m.countAr;

// ---- the five shapes Arabic actually has ----
eq('zero is a sentence, not "0 إعلان"', c(0, m.ADS), 'مفيش إعلانات');
eq('one is the singular', c(1, m.ADS), 'إعلان واحد');
eq('two is the dual, with no digit in it', c(2, m.ADS), 'إعلانين');
eq('three takes the plural', c(3, m.ADS), '3 إعلانات');
eq('ten still takes the plural', c(10, m.ADS), '10 إعلانات');
eq('eleven goes back to the singular', c(11, m.ADS), '11 إعلان');
eq('and a hundred too', c(100, m.ADS), '100 إعلان');
eq('the zero case of views is its own sentence', c(0, m.VIEWS), 'لسه مفيش مشاهدات');
eq('one view', c(1, m.VIEWS), 'مشاهدة واحدة');
eq('two views', c(2, m.VIEWS), 'مشاهدتين');
eq('seven views', c(7, m.VIEWS), '7 مشاهدات');
eq('forty views', c(40, m.VIEWS), '40 مشاهدة');
eq('one rating', c(1, m.RATINGS), 'تقييم واحد');
eq('two ratings', c(2, m.RATINGS), 'تقييمين');
eq('four ratings', c(4, m.RATINGS), '4 تقييمات');
eq('twelve ratings', c(12, m.RATINGS), '12 تقييم');
eq('no deals yet', c(0, m.DEALS), 'مفيش صفقات مكتملة');
eq('one deal', c(1, m.DEALS), 'عملية واحدة مكتملة');
eq('two deals', c(2, m.DEALS), 'عمليتين مكتملتين');
eq('three deals', c(3, m.DEALS), '3 عمليات مكتملة');
eq('twenty deals', c(20, m.DEALS), '20 عملية مكتملة');
eq('one active ad', c(1, m.ACTIVE_ADS), 'إعلان واحد نشط');
eq('two active ads', c(2, m.ACTIVE_ADS), 'إعلانين نشطين');
eq('three active ads', c(3, m.ACTIVE_ADS), '3 إعلانات نشطة');
eq('eleven active ads', c(11, m.ACTIVE_ADS), '11 إعلان نشط');
eq('no active ads', c(0, m.ACTIVE_ADS), 'مفيش إعلانات نشطة');
eq('one day', c(1, m.DAYS), 'يوم واحد');
eq('two days', c(2, m.DAYS), 'يومين');
eq('five days', c(5, m.DAYS), '5 أيام');
eq('fifteen days', c(15, m.DAYS), '15 يوم');
eq('one month', c(1, m.MONTHS), 'شهر واحد');
eq('two months', c(2, m.MONTHS), 'شهرين');
eq('five months', c(5, m.MONTHS), '5 شهور');
eq('one year', c(1, m.YEARS), 'سنة واحدة');
eq('two years', c(2, m.YEARS), 'سنتين');
eq('three years', c(3, m.YEARS), '3 سنين');
eq('a decade', c(10, m.YEARS), '10 سنين');
eq('twelve years', c(12, m.YEARS), '12 سنة');

// ---- numbers that are not counts still land somewhere sensible ----
eq('a negative count is read as its size', c(-3, m.ADS), '3 إعلانات');
eq('a decimal is truncated, never "3.5 إعلانات"', c(3.7, m.ADS), '3 إعلانات');
eq('NaN is treated as zero', c(NaN, m.ADS), m.ADS.zero);
eq('a string of digits still works', c('4', m.ADS), '4 إعلانات');

// ---- every catalogue entry is a finished phrase ----
const catalogue = Object.entries(m).filter(([, v]) => v && typeof v === 'object' && 'zero' in v && 'many' in v);
ok('the catalogue holds every noun the app counts', catalogue.length >= 10, String(catalogue.length));
for (const [name, forms] of catalogue) {
  for (const n of [0, 1, 2, 3, 11]) {
    const text = c(n, forms);
    ok(`${name} at ${n} leaves no placeholder behind`, !text.includes('%n'), text);
    ok(`${name} at ${n} is not empty`, text.trim().length > 0, text);
    ok(`${name} at ${n} has no double space`, !text.includes('  '), text);
  }
  ok(`${name} has a number only where Arabic wants one`, !/[0-9]/.test(c(1, forms)) && !/[0-9]/.test(c(2, forms)), `${c(1, forms)} / ${c(2, forms)}`);
}

// ---- the app's own source: no screen glues a number onto a counted noun ----
const walk = (dir, acc = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['node_modules', '.expo', 'dist', 'tests'].includes(e.name)) walk(p, acc); }
    else if (/\.(tsx|ts)$/.test(e.name)) acc.push(p);
  }
  return acc;
};
const files = [...walk(path.join(APP_DIR, 'app')), ...walk(path.join(APP_DIR, 'src')), ...walk(path.join(APP_DIR, 'components'))];
ok('the sweep found the app\'s files', files.length >= 15, String(files.length));
// every noun the app counts
const NOUNS = ['إعلان', 'إعلانات', 'تقييم', 'تقييمات', 'مشاهدة', 'مشاهدات', 'عملية', 'عمليات', 'صفقة', 'صفقات', 'رسالة', 'رسايل', 'عرض', 'عروض'];
const comment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);

// (a) an interpolation straight in front of the noun: `${data.views} مشاهدة`
const glued = [];
for (const f of files) {
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (comment(line)) return;
    for (const noun of NOUNS) {
      if (new RegExp('\\$\\{[^}]*\\}\\s*' + noun).test(line)) glued.push(`${path.relative(APP_DIR, f)}:${i + 1}: ${line.trim().slice(0, 90)}`);
    }
  });
}
eq('no screen builds a counted phrase by gluing a number to a noun', glued, []);

// (b) the shape that got past the first sweep: the number is a JSX child of its own element and the counted noun is
// in the element next to it - `<Text>{user.deals_completed || 0}</Text>` then `<Text>صفقات مكتملة</Text>` renders
// «0 صفقات مكتملة». A JSX child that is a number has to be a counted phrase instead.
const numberChild = (line) => {
  // `>{expr}<` or a lone `{expr}` on its own line: both are text the person reads
  const found = [];
  // a JSX child: an expression right after a `>`, whatever follows it inside the element
  for (const m of line.matchAll(/(?<=>)\s*\{([^{}]+)\}/g)) found.push(m[1].trim());
  for (const m of line.matchAll(/^\s*\{([^{}]+)\}\s*$/g)) found.push(m[1].trim());
  return found.filter((expr) => {
    if (/^(styles|colors|fonts|space|radius|shadow)\./.test(expr)) return false;   // a style prop, not text
    if (/^['"]/.test(expr)) return false;                                          // a literal word
    if (/countAr\(|\w+Label\(|\w+Text\(|\w+Head\(|formatPrice\(|formatAmount\(|starString\(/.test(expr)) return false;
    // only expressions that can be a number: a literal 0, `x || 0`, Number(x), or an identifier whose name says
    // it is a count
    if (/^(0|Number\([^)]*\))$/.test(expr)) return true;
    if (/\|\|\s*0$/.test(expr)) return true;
    const name = expr.replace(/\s*\|\|\s*0$/, '').split('.').pop() || '';
    return /(count|views|deals|completed|total|length|num|items|rows)$/i.test(name);
  });
};
const adjacent = [];
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (comment(line)) return;
    if (!NOUNS.some((n) => line.includes(n))) return;
    const near = [lines[i - 2], lines[i - 1], line, lines[i + 1], lines[i + 2]].filter(Boolean);
    for (const l of near) {
      const hit = numberChild(l);
      if (hit.length) { adjacent.push(`${path.relative(APP_DIR, f)}:${i + 1}: ${line.trim().slice(0, 70)} <-- ${hit[0]}`); break; }
    }
  });
}
eq('no screen renders a bare number next to a counted noun', adjacent, []);

ok('the counted phrases come from the one module', files.some((f) => /arabic-count/.test(fs.readFileSync(f, 'utf8'))));
const countedUsers = files.filter((f) => /from '.*arabic-count'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(APP_DIR, f));
ok('and the screens that count things use it', countedUsers.length >= 4, JSON.stringify(countedUsers));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
