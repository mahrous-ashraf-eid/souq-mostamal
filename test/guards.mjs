// Repo guards: the checks that are cheap, exact, and would otherwise be done by hand and forgotten.
//
//   npm run lint
//
// Two jobs: (1) every server-side file parses, (2) the things that quietly rot are still in place:
// workflow hygiene, the suite list matching the disk, no database or secret files in the tree, and
// no focused test left behind. A guard that cannot be checked exactly does not belong here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// Counted through the suite's own helper, so this file is a protocol entry like any other: its number
// comes from the call that decided each guard, and the harness checks it against the printed lines in
// both directions. As `npm run lint` alone it was a guard nothing ran, and two of its assertions had
// already rotted to testing the harness's wording.
import gate from '../test/helpers/assert.cjs';
import { parseAssertions } from './gate-rules.cjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const failures = [];
const ok = (name, cond, detail = '') => {
  if (!gate.assertion(name, cond, detail)) failures.push(`${name}${detail ? ' - ' + detail : ''}`);
};

const walk = (dir, exts, acc = []) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (['node_modules', '.git', 'dist', 'data', 'coverage', 'reports'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, exts, acc);
    else if (exts.some((x) => e.name.endsWith(x))) acc.push(full);
  }
  return acc;
};

// 1. every server-side file parses --------------------------------------------------------------
const codeDirs = ['server', 'test', 'tests', 'scripts', 'journey', 'security'].map((d) => path.join(ROOT, d));
const codeFiles = codeDirs.flatMap((d) => walk(d, ['.js', '.mjs', '.cjs']));
const syntaxErrors = [];
for (const file of codeFiles) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) syntaxErrors.push(`${path.relative(ROOT, file)}: ${(r.stderr || '').split('\n').find((l) => /Error/.test(l)) || 'parse error'}`);
}
ok(`syntax: ${codeFiles.length} files parse`, syntaxErrors.length === 0, syntaxErrors.slice(0, 3).join(' | '));

// 2. workflow hygiene ---------------------------------------------------------------------------
const wfDir = path.join(ROOT, '.github', 'workflows');
const workflows = fs.existsSync(wfDir) ? fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)) : [];
ok('workflows exist', workflows.length > 0);
for (const file of workflows) {
  const text = fs.readFileSync(path.join(wfDir, file), 'utf8');
  const lines = text.split('\n');
  ok(`${file}: no continue-on-error`, !/continue-on-error/.test(text));
  ok(`${file}: declares permissions`, /^permissions:/m.test(text));
  ok(`${file}: has a concurrency group`, /^concurrency:/m.test(text));
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt === -1) { ok(`${file}: has jobs`, false); continue; }
  const starts = [];
  for (let i = jobsAt + 1; i < lines.length; i++) if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) starts.push(i);
  ok(`${file}: has jobs`, starts.length > 0);
  for (const start of starts) {
    const name = lines[start].trim().replace(':', '');
    const end = starts.find((s) => s > start) ?? lines.length;
    const block = lines.slice(start, end).join('\n');
    ok(`${file}:${name} has timeout-minutes`, /timeout-minutes:/.test(block));
    ok(`${file}:${name} has runs-on`, /runs-on:/.test(block));
  }
}

// 3. the suite list matches the disk -------------------------------------------------------------
const suite = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'suite.json'), 'utf8'));
const missing = suite.scripts.filter((s) => !fs.existsSync(path.join(ROOT, s.path))).map((s) => s.path);
ok(`suite: ${suite.scripts.length} scripts all exist`, missing.length === 0, missing.join(', '));
const dupes = suite.scripts.map((s) => s.path).filter((p, i, a) => a.indexOf(p) !== i);
ok('suite: no duplicate entries', dupes.length === 0, dupes.join(', '));
const quarantined = suite.scripts.filter((s) => s.tier === 'quarantine');
const badQuarantine = quarantined.filter((s) => !s.quarantine || !s.quarantine.reason || !s.quarantine.owner || !s.quarantine.exit_by);
ok(`quarantine: ${quarantined.length} entries carry reason, owner and exit date`, badQuarantine.length === 0, badQuarantine.map((s) => s.path).join(', '));
const today = new Date().toISOString().slice(0, 10);
const expired = quarantined.filter((s) => s.quarantine && s.quarantine.exit_by < today).map((s) => `${s.path} (exit_by ${s.quarantine.exit_by})`);
ok('quarantine: no entry is past its exit date', expired.length === 0, expired.join(', '));

// 4. no database, backup or secret files in the tree --------------------------------------------
const strayData = walk(ROOT, ['.db', '.sqlite', '.db-wal', '.db-shm', '.bak'])
  .filter((f) => !/[\\/](data|backups)[\\/]/.test(f))
  // tests/fixtures holds the committed snapshot the upgrade test runs against (docs/migrations.md);
  // it is a deliberate input, not a stray database.
  .filter((f) => !/[\\/]tests[\\/]fixtures[\\/]/.test(f))
  .map((f) => path.relative(ROOT, f));
ok('no stray database files', strayData.length === 0, strayData.slice(0, 5).join(', '));
const envFiles = fs.readdirSync(ROOT).filter((f) => /^\.env(\..+)?$/.test(f) && f !== '.env.example');
ok('no .env file in the tree', envFiles.length === 0, envFiles.join(', '));

// 5. nobody left a focused test behind ----------------------------------------------------------
const focused = [...walk(path.join(ROOT, 'tests'), ['.mjs', '.js']), ...walk(path.join(ROOT, 'test'), ['.mjs', '.js'])]
  .filter((f) => /\.(only)\(/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f));
ok('no focused (.only) test', focused.length === 0, focused.join(', '));

// 6. the report folders cannot be committed -----------------------------------------------------
const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
ok('.gitignore covers reports and coverage', /^reports\/$/m.test(gitignore) && /^coverage\/$/m.test(gitignore));

// 7. numbers are Latin digits everywhere ---------------------------------------------------------
// A price printed as ٨٬٥٠٠ reads as a different number to most people and cannot be copied into a
// calculator. The locale suffix is the fix; this keeps it from creeping back into one screen.
const uiFiles = [...walk(path.join(ROOT, 'web', 'src'), ['.js', '.jsx']), ...walk(path.join(ROOT, 'server'), ['.js'])];
const bareArabicLocale = uiFiles
  .filter((f) => /['"]ar-EG['"]/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f));
ok('no bare ar-EG locale: digits stay Latin', bareArabicLocale.length === 0, bareArabicLocale.join(', '));
// The guard has to be able to fail, so prove the plain locale really does produce those digits.
const plainLocale = new Intl.NumberFormat('ar-EG').format(8500);
const latnLocale = new Intl.NumberFormat('ar-EG-u-nu-latn').format(8500);
ok('the latin locale formats 8500 with Latin digits', !/[٠-٩]/.test(latnLocale) && latnLocale.includes('8'), latnLocale);
ok('and the plain locale still produces Arabic-Indic digits, so the check bites', /[٠-٩]/.test(plainLocale), plainLocale);

// 7b. one place decides whether an uploaded path may be attached ----------------------------------
// Every image list a client sends passes through sanitizeImageList, so the ownership check belongs
// inside it. If a caller forgets to inject it, a path must be refused (fail closed), never waved through.
const svgSrc = fs.readFileSync(path.join(ROOT, 'server', 'svg.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
const mediaSrc = fs.readFileSync(path.join(ROOT, 'server', 'media.js'), 'utf8');
ok('the path check lives in media.js', /export function checkUploadedImagePath/.test(mediaSrc));
ok('sanitizeImageList refuses a path when no check is injected', /if \(!checkPath\) return \{ images: \[\], rateLimited: false, error:/.test(svgSrc));
const sanitizeCalls = [...indexSrc.matchAll(/await sanitizeImageList\(.*/g)].map((m) => m[0]);
ok(`every sanitizeImageList call injects the check (${sanitizeCalls.length})`, sanitizeCalls.length > 0 && sanitizeCalls.every((c) => c.includes('checkPath')));
ok('no second copy of the ownership check on the listing routes', (indexSrc.match(/not your file/g) || []).length === 2);

// 8. a failed request is never rendered as an empty result --------------------------------------
// "No results for these filters" is a claim about the marketplace. When the request never arrived,
// that claim is false, and it sends the buyer off to widen a search that never ran.
const browseSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages', 'Browse.jsx'), 'utf8');
const homeSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages', 'Home.jsx'), 'utf8');
ok('Browse does not turn a failed load into an empty list', !/catch\(\(\) => \{ setData\(\{ listings: \[\], count: 0, pages: 1 \}\)/.test(browseSrc));
ok('Browse shows an error panel with a retry', /role="alert"/.test(browseSrc) && /t\('list\.errTitle'\)/.test(browseSrc));
ok('Home does not turn a failed load into an empty shelf', !/catch\(\(\) => setFeatured\(\[\]\)\)/.test(homeSrc) && !/catch\(\(\) => setLatest\(\[\]\)\)/.test(homeSrc));
ok('Home shows the same error panel', /t\('list\.errTitle'\)/.test(homeSrc));

// 7. one place decides who may read a stored file -------------------------------------------------
// The write side grew a hole because the same rule was written out twice and only one copy was
// fixed. The read side is now media.canReadMedia; a route that compares user ids itself is the
// first symptom of the same drift, so it fails the build.
const readRuleFiles = codeFiles
  .filter((f) => f.startsWith(path.join(ROOT, 'server')))
  .filter((f) => /media\.user_id\s*===|media\.user_id\s*!==|ownerId\s*===\s*req\.user\.id/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f));
ok('reading a stored file is decided only in server/media.js', readRuleFiles.length === 0, readRuleFiles.join(', '));
ok('and that decision is a named function', /export function canReadMedia\(/.test(mediaSrc));

// 9. no test that can skip itself -----------------------------------------------------------------
// The shape that hid four assertions: a schema change wrapped in try/catch with a flag, so when the
// ALTER threw the whole block was skipped and the run still looked green. A test may only change the
// schema after asking PRAGMA whether the column is missing, and a failure there has to be a failure.
const testFiles = [...walk(path.join(ROOT, 'tests'), ['.mjs', '.js']), ...walk(path.join(ROOT, 'test'), ['.mjs', '.js'])];
const swallowedSchema = testFiles
  // this file carries the shape as a sample string, so it is the one file that must not be scanned
  .filter((f) => path.relative(ROOT, f) !== path.join('test', 'guards.mjs'))
  .filter((f) => /try\s*\{[^}]*ALTER\s+TABLE[\s\S]{0,200}?catch/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f));
ok('no test swallows a schema change in a try/catch', swallowedSchema.length === 0, swallowedSchema.join(', '));
// and the check has to be able to fail: the exact shape that hid the four assertions still matches
const swallowSample = "let linkCols = false;\ntry {\n  db.exec('ALTER TABLE media ADD COLUMN message_id INTEGER');\n  linkCols = true;\n} catch { linkCols = false; }\nif (linkCols) {";
ok('the swallow check still matches the shape it was written for', /try\s*\{[^}]*ALTER\s+TABLE[\s\S]{0,200}?catch/.test(swallowSample));

// 10. one list decides which categories may carry a rental ---------------------------------------
// On 10 Dec 2026 the API refused «إيجار» outside vehicles/property/services while the demo seed
// published six rentals in electronics, appliances and sports through raw SQL, where no route check
// could see them: the form hid the option and the browse page showed the ads anyway. Two lists that
// nobody compared is how that happens, so a second copy of this list fails the build.
const seedSrc = fs.readFileSync(path.join(ROOT, 'server', 'seed.js'), 'utf8');
const rentPolicySrc = fs.readFileSync(path.join(ROOT, 'server', 'rent-policy.js'), 'utf8');
const triple = /['"]vehicles['"]\s*,\s*['"]property['"]\s*,\s*['"]services['"]/;
const rentListFiles = [...walk(path.join(ROOT, 'server'), ['.js']), ...walk(path.join(ROOT, 'tests'), ['.mjs', '.js']), ...walk(path.join(ROOT, 'test'), ['.mjs', '.js'])]
  .filter((f) => !['server/rent-policy.js', 'test/guards.mjs'].includes(path.relative(ROOT, f)))
  .filter((f) => triple.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(ROOT, f));
ok('the rent categories are written once, in server/rent-policy.js', rentListFiles.length === 0, rentListFiles.join(', '));
ok('and that one list is what the API and the seed both read', /from '\.\/rent-policy\.js'/.test(indexSrc) && /from '\.\/rent-policy\.js'/.test(seedSrc));
ok('the seed refuses to finish with a rental in a refused category', /export function assertRentCategories/.test(seedSrc) && /^\s+assertRentCategories\(\);$/m.test(seedSrc));
// and the scan has to be able to fail: the exact line that shipped in seed.js still matches
ok('the second-copy check still matches the shape it was written for', triple.test("const RENT_CATEGORIES = ['vehicles', 'property', 'services'];"));

// 11. the publish form never answers a server error with a general toast -------------------------
// «حصل خطأ أثناء النشر» throws away the one thing the server sent: which field, how long to wait, or
// that the account is suspended. The table lives in web/src/post-errors.js and Post.jsx renders it.
const postSrc = fs.readFileSync(path.join(ROOT, 'web', 'src', 'pages', 'Post.jsx'), 'utf8');
ok('the publish path does not fall back to a general error toast', !/toast\(t\('post\.toast\.err'\)/.test(postSrc));
ok('and it renders the translated errors instead', /translatePostError\(/.test(postSrc) && /className="err-summary"/.test(postSrc));
// the check has to be able to fail: the line that shipped in Post.jsx still matches
ok('the general-toast check still matches the shape it was written for', /toast\(t\('post\.toast\.err'\)/.test("    } catch (e) {\n      toast(t('post.toast.err'), true);"));


// 12. a test count written by hand is a count that goes stale ---------------------------------------
// The gate prints its own counts (scripts, printed assertions, and how many scripts assert by exit code
// only). Any copy of those numbers in prose drifts the moment a test is added, and a stale number is read
// as coverage. So the README may point at the gate's line but may not restate a script/assertion pair,
// and the gate must keep printing the exit-code-only half of the line.
const readmeSrc = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const harnessSrc = fs.readFileSync(path.join(ROOT, 'test', 'with-server.cjs'), 'utf8');
const gateRulesSrc = fs.readFileSync(path.join(ROOT, 'test', 'gate-rules.cjs'), 'utf8');
ok('the README carries no hand-written script/assertion count', !/\b\d+\s+scripts?\b[^.\n]*\b\d+\s+assertions?\b/i.test(readmeSrc), (readmeSrc.match(/\b\d+\s+scripts?\b[^.\n]*\b\d+\s+assertions?\b/i) || [''])[0]);
// This guard used to assert the harness's sentences, and it was red on the tree for weeks because nothing
// ran guards.mjs at all. It now runs the gate on two throwaway scripts and reads what came out: one probe
// prints only a summary line, the other prints its assertions. Both the count and the names have to come
// from that run. The probes are written and deleted here, so no committed fixture joins the suite walk;
// the deletion is in a finally, and a crash leaves a file the gate's own leftover check will name.
const probeA = path.join(ROOT, 'test', '.probe-exit-only.mjs');
const probeB = path.join(ROOT, 'test', '.probe-prints.mjs');
let gateOut = '';
try {
  fs.writeFileSync(probeA, 'console.log("SUMMARY passed=1 failed=0");\n');
  fs.writeFileSync(probeB, 'console.log("PASS one");\nconsole.log("SUMMARY passed=1 failed=0");\n');
  // the port and the gate nonce belong to the run that started this one; the probe run must pick its own
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/port/i.test(k) || k === 'SOUQ_GATE_NONCE') delete env[k];
  const r = spawnSync(process.execPath, ['test/with-server.cjs', 'test/.probe-exit-only.mjs', 'test/.probe-prints.mjs'], { cwd: ROOT, encoding: 'utf8', env });
  gateOut = (r.stdout || '') + (r.stderr || '');
} finally {
  for (const f of [probeA, probeB]) { try { fs.unlinkSync(f); } catch { } }
}
const printedLine = (gateOut.match(/^assertions printed:.*$/m) || [''])[0];
const ruleLine = (gateOut.match(/^counting rule:.*$/m) || [''])[0];
const exitOnlyHalf = printedLine.includes('line-by-line assertions:') ? printedLine.split('line-by-line assertions:')[1] : '';
ok('the gate names the script that asserts by exit code only, and not the one that prints', exitOnlyHalf.includes('.probe-exit-only.mjs') && !exitOnlyHalf.includes('.probe-prints.mjs'), printedLine.slice(0, 220));
ok('and it counts that bucket from the run rather than printing a constant', /1 scripts print no line-by-line assertions/.test(printedLine), printedLine.slice(0, 220));
// the check has to be able to fail: the pair that shipped in the README before this guard
ok('the stale-count check still matches the shape it was written for', /\b\d+\s+scripts?\b[^.\n]*\b\d+\s+assertions?\b/i.test('runs the whole gate: 48 scripts, 659 assertions.'));

// 13. the gate counts what scripts say about themselves, in its own bucket --------------------------
// Most scripts that print no line-per-assertion still state a count in one summary line ("26 passed, 0
// failed"). Folding that into the printed count would call two different kinds of evidence one number;
// dropping it (what the gate did until now) made the number understate the work. So the gate has to
// print the bucket, name it, and carry the counting rule next to it - a reader should not have to guess
// what the number counts.
ok('the gate prints the summary-line bucket', /assertions a script states in one summary line/.test(harnessSrc));
ok('and it counts that bucket from the run', /const statedCount = statedScripts\.reduce/.test(harnessSrc));
// The rule the gate prints, applied: every marker the printed rule names has to be honoured by the parser
// the harness counts with, in the direction the rule claims, and a summary line must not be counted as a
// printed assertion. Rephrasing the sentence stays green; printing a rule the gate does not apply goes red.
const passWords = ['PASS', 'pass', 'ok', 'success', '✓', '✔'];
const failWords = ['FAIL', 'FAILED', 'FAILURE', 'ERROR', 'HOLE', 'BROKEN', 'NOT OK', '✗', '✘', '×', '✖', '✕'];
const honoured = (w, want) => { const a = parseAssertions(w + ' the thing\n'); return a.length === 1 && a[0].ok === want; };
const diverged = [
  ...passWords.filter((w) => ruleLine.includes(w) && !honoured(w, true)),
  ...failWords.filter((w) => ruleLine.includes(w) && !honoured(w, false)),
];
ok('the counting rule the gate prints is the one it applies', ruleLine !== '' && diverged.length === 0 && parseAssertions('SUMMARY passed=3 failed=1\n').filter((a) => a.ok).length === 0, diverged.length ? 'the rule claims: ' + diverged.join(', ') : 'no rule line printed');
ok('the summary-bucket check still matches the shape it was written for', !/assertions a script states in one summary line/.test('assertions printed: 760 (0 failing) by 35 of 61 scripts'));

// 14. no assertion counts a call without checking anything -----------------------------------------
// `assertion('x', true)` increments the helper's counter and asserts nothing: the purest way to meet a
// floor without testing anything. The architect grepped all 22 converted scripts and found none, so this
// is a guard against the future, not a cleanup. A condition may be any expression except the literal.
// this file is excluded because its own self-test string below IS the shape the rule forbids: a guard
// that flags itself teaches people to ignore it
const literalTrue = codeFiles
  .filter((file) => path.relative(ROOT, file) !== 'test/guards.mjs')
  .filter((file) => /assertion\(\s*(['"`])[^'"`]*\1\s*,\s*true\s*[,)]/.test(fs.readFileSync(file, 'utf8')))
  .map((file) => path.relative(ROOT, file));
ok('no assertion passes the literal true as its condition', literalTrue.length === 0, literalTrue.join(', '));
ok('and that rule still matches the shape it was written for', /assertion\(\s*(['"`])[^'"`]*\1\s*,\s*true\s*[,)]/.test("assertion('x', true);"));

gate.report();
if (failures.length) { console.error('\n' + failures.join('\n')); process.exit(1); }
