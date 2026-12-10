// Every file that looks like a test, anywhere in the repo, has to be run by something - or be listed
// here with a reason and a way back.
//
// Why this exists: tests/wanted-wildcard-and-empty-q.test.mjs sat in tests/ and was NOT in
// test/suite.json, so the gate never ran it. A file that looks like a test and never runs is worse than
// no file at all - it reads as coverage. Three more were in the same state when this guard was written
// (a11y-sweep.mjs, analytics-shots.mjs, paymob.test.mjs); they are in the suite now.
//
// What this guard actually covers (the first version claimed more than it did): it walks three roots
// RECURSIVELY - tests/, test/ and mobile/rn/tests/ - and skips node_modules. The first version read
// only the top level of tests/, so mobile/rn/tests/*.test.mjs and test/*.mjs were outside it while the
// comment said "every test file in tests/". Four mobile tests and two test/*.js case files were
// invisible to it. If a guard covers half the truth, it says half the truth.
//
// What it does NOT cover, stated plainly: it says nothing about whether a file that IS in the suite
// asserts anything. A script in the suite that runs and exits 0 without checking anything passes this
// guard. That is a different guard's job (test/guards.mjs) and it is not fully done.
//
//   node test/with-server.cjs tests/suite-coverage.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const { GATE_SELF } = createRequire(import.meta.url)('../test/gate-rules.cjs');

// Converted to the suite's assertion helper. This file prints its assertions line by line and states no
// number, and the harness measures a floor for an unmarked entry from the number the script states - which
// for a line-printing script is zero. So the file that guards the suite was the one entry with no floor at
// all. Through the helper it prints the lines, states the same number in its gate line, and carries a
// floor in test/suite.json like every other converted entry.
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion;

const ROOT = path.resolve(import.meta.dirname, '..');
const suite = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/suite.json'), 'utf8'));
const inSuite = new Set(suite.scripts.map((s) => s.path));

// The three folders that hold test-shaped files. Adding a fourth means adding it here and saying why.
const ROOTS = ['tests', 'test', 'mobile/rn/tests'];

// file -> why it is not a case file in test/suite.json, and what would bring it back.
// A helper is not a test; a runner is not a test. Each entry below is checked below: helpers must be
// imported by something, and the mobile files must be named by the app's own `npm test` script.
const EXCEPTIONS = {
  'test/stability.mjs': 'a repeat-run harness (`npm run test:stability`) that re-runs the suite for flakiness, not a case file',
  'test/split-suite.mjs': 'the batch generator that cuts test/suite.json into runs; imported by this guard, asserts nothing itself',
  'test/floors.mjs': 'the floor generator: reads a green run\'s summary and writes the per-entry floors, the unmarked list and the static tap floors. Asserts nothing itself; tests/suite-coverage.test.mjs and the harness are what hold it to account',
  'test/helpers/free-port.mjs': 'helper imported by suite files; it finds a free port and asserts nothing',
  'test/helpers/ui-kit.mjs': 'helper imported by the .ui.mjs journeys; it asserts nothing on its own',
  'test/helpers/assert.cjs': 'the assertion helper the converted scripts count through: it prints the line and the ##GATE## count, and asserts nothing on its own',
  'test/gate-rules.cjs': 'the gate\'s own rules (failure detection, ##GATE##, tap); imported by the harness and by tests/gate-formats.test.mjs and tests/gate-tap.test.mjs, which are what test it',
  'test/with-server.cjs': 'the test harness itself: boots a throwaway server and runs the scripts given to it; it asserts nothing about the product',
  'tests/fake-clock.cjs': 'a preload that freezes Date at FAKE_NOW for day-boundary.test.mjs (`node -r ./tests/fake-clock.cjs`); a helper, not a case file',
  'mobile/rn/tests/browse.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate, which installs server deps only',
  'mobile/rn/tests/messages.test.mjs': 'needs the app node_modules (compiles src/api.ts). Run by `npm test` in the CI mobile job',
  'mobile/rn/tests/refresh.test.mjs': 'needs the app node_modules (compiles src/api.ts). Run by `npm test` in the CI mobile job',
  'mobile/rn/tests/sell.test.mjs': 'needs the app node_modules (compiles src/api.ts). Run by `npm test` in the CI mobile job',

  'mobile/rn/tests/arabic-count.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/demo-copy.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/favorite-hearts.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/favorites.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/my-listings.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/notifications.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/offers.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/saved-searches.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/seller.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/session.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/verify.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
  'mobile/rn/tests/wanted.test.mjs': 'needs the app node_modules (compiles src/api.ts with the app typescript). Run by `npm test` in the CI mobile job, not by the server gate',
};

const walk = (rel) => {
  const out = [];
  const rec = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) rec(p);
      else if (/\.(mjs|js|cjs)$/.test(e.name)) out.push(p);
    }
  };
  if (fs.existsSync(path.join(ROOT, rel))) rec(rel);
  return out;
};

const perRoot = Object.fromEntries(ROOTS.map((r) => [r, walk(r)]));
const onDisk = Object.values(perRoot).flat().sort();

// structural, not just outcome: if a root is renamed or the walk breaks, the scan goes quiet and the
// assertions below would pass over an empty list. Every root has to contribute files.
for (const r of ROOTS) {
  ok(`the scan reached ${r}/`, perRoot[r].length > 0, `${perRoot[r].length} files`);
}
ok('the scan is recursive, not one folder deep', onDisk.some((f) => f.includes('/helpers/')) && onDisk.some((f) => f.startsWith('mobile/rn/tests/')),
  `${onDisk.length} files: ${onDisk.slice(0, 3).join(', ')} ...`);

const missing = onDisk.filter((f) => !inSuite.has(f) && !(f in EXCEPTIONS));
ok('every test-shaped file in the three roots is in the suite or excused with a reason', missing.length === 0,
  `${missing.length} not in test/suite.json and not excused: ${missing.join(', ')}`);

const excusedButPresent = Object.keys(EXCEPTIONS).filter((f) => inSuite.has(f));
ok('no file is both excused and in the suite', excusedButPresent.length === 0, excusedButPresent.join(', '));

const excusedButGone = Object.keys(EXCEPTIONS).filter((f) => !fs.existsSync(path.join(ROOT, f)));
ok('no excuse points at a file that no longer exists', excusedButGone.length === 0,
  `${excusedButGone.join(', ')} - delete the excuse or restore the file`);

const reasonsMissing = Object.entries(EXCEPTIONS).filter(([, why]) => typeof why !== 'string' || why.trim().length < 20);
ok('every excuse says why, in words', reasonsMissing.length === 0, reasonsMissing.map(([f]) => f).join(', '));

// an excuse is only honest if the file is really doing something elsewhere: a helper has to be
// imported, and a mobile case file has to be named by the app's own test command.
const allText = onDisk.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
const appPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'mobile/rn/package.json'), 'utf8'));
const appTest = String((appPkg.scripts || {}).test || '');
const helperExcuses = Object.keys(EXCEPTIONS).filter((f) => f.includes('/helpers/') || /(guards|stability|split-suite)\.mjs$/.test(f));
const unusedHelpers = helperExcuses.filter((f) => {
  const base = path.basename(f);
  if (base === 'split-suite.mjs') return !allText.includes('split-suite.mjs');
  return !(allText.includes(base) || JSON.stringify(appPkg).includes(base)) && !fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').includes(base);
});
ok('every excused helper or runner is named somewhere else', unusedHelpers.length === 0, unusedHelpers.join(', '));

const mobileFiles = Object.keys(EXCEPTIONS).filter((f) => f.startsWith('mobile/rn/tests/'));
const notInAppTest = mobileFiles.filter((f) => !appTest.includes(path.basename(f)));
ok('every excused mobile test is named by mobile/rn `npm test`', notInAppTest.length === 0,
  `${notInAppTest.join(', ')} - the app's test script is: ${appTest}`);

const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const mobileJob = ci.slice(ci.indexOf('\n  mobile:'), ci.indexOf('\n  mobile:') > -1 ? ci.indexOf('\n  # ', ci.indexOf('\n  mobile:')) : -1);
ok('the CI mobile job actually runs the app tests', /run:\s*npm test\b/.test(mobileJob === '' ? ci : mobileJob),
  'no `npm test` step in the mobile job: the four mobile tests would be excused from the gate and run by nobody');

const gone = [...inSuite].filter((p) => !fs.existsSync(path.join(ROOT, p)));
ok('every path in the suite exists on disk', gone.length === 0, gone.join(', '));

const tiers = new Set(['required', 'quarantine']);
const badTier = suite.scripts.filter((s) => !tiers.has(s.tier)).map((s) => s.path);
ok('every suite entry has a known tier', badTier.length === 0, badTier.join(', '));

// a quarantined entry without an owner, a reason and an end date is a forgotten test wearing a label
const quarantined = suite.scripts.filter((s) => s.tier === 'quarantine');
const thinQuarantine = quarantined.filter((s) => !(s.quarantine && s.quarantine.reason && s.quarantine.owner && s.quarantine.exit_by && s.quarantine.fix));
ok('every quarantined script names a reason, an owner, an exit date and a way out', thinQuarantine.length === 0,
  thinQuarantine.map((s) => s.path).join(', '));

const dupes = suite.scripts.map((s) => s.path).filter((p, i, a) => a.indexOf(p) !== i);
ok('no script is listed twice in the suite', dupes.length === 0, [...new Set(dupes)].join(', '));

// the guard itself has to be in the suite, or it is the very thing it warns about
ok('this guard is itself in the suite', inSuite.has('tests/suite-coverage.test.mjs'));

// ---- the batches the gate actually runs come from the suite, and cover it by name ----
// This is the failure this file exists for, one level up: a hand-kept batch list went stale when the
// suite grew, and a run that claimed to be the full gate covered 71 of 73 scripts. The batches are
// computed from test/suite.json by test/split-suite.mjs, and this asserts the union is the suite.
const { runnablePaths, splitSuite } = await import('../test/split-suite.mjs');
const expected = runnablePaths(suite);
const batches = splitSuite(suite, 6);
const covered = batches.flat();
const notCovered = expected.filter((p) => !covered.includes(p));
ok('every script the gate must run lands in a batch', notCovered.length === 0,
  `${notCovered.length} in no batch: ${notCovered.join(', ')}`);
const twice = covered.filter((p, i) => covered.indexOf(p) !== i);
ok('no script is in two batches at once', twice.length === 0, [...new Set(twice)].join(', '));
ok('the batches together are exactly the suite, by name',
  covered.length === expected.length && expected.every((p) => covered.includes(p)),
  `${covered.length} batched vs ${expected.length} in the suite`);
ok('no batch is empty', batches.every((b) => b.length > 0), JSON.stringify(batches.map((b) => b.length)));
const strays = covered.filter((p) => !inSuite.has(p));
ok('no batch runs a script the suite does not list', strays.length === 0, strays.join(', '));

// --- the floors: a file count cannot see a file shrink, so each entry carries its own floor -------
// Written by test/floors.mjs from a green run. The rules: only ever raise, never lower, and the
// unmarked list is a LIST because a number hides which files it counts.
const floors = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/floors.json'), 'utf8'));
// REMOVED, with the reason (plan 14.1): `the suite is not smaller than its entry floor` and `the marked
// population is not smaller than its floor` compared the live numbers against floors.json, which
// test/floors.mjs rewrote in the same pass it read them - so both could only ever pass. Measured by
// architect: delete three entries from suite.json, run floors.mjs, and both went green. Their ground is
// covered by the check below, "every test file on disk is in the suite or excused", which names the path
// instead of comparing a number, and by the per-entry floors in suite.json, which are compared against a
// real run by test/with-server.cjs. Nothing replaced them here; this comment is what says where they went.
const floorsRead = floors; // still read for its note, so the file is not silently unused
const unmarkedCommitted = fs.readFileSync(path.join(ROOT, 'test/unmarked.txt'), 'utf8').split('\n').filter(Boolean).sort();
const unmarkedReal = suite.scripts.filter((s) => s.protocol === undefined || s.protocol === null).map((s) => s.path).sort();
ok('the unmarked list on disk is exactly the entries with no protocol marker', unmarkedCommitted.length === unmarkedReal.length && unmarkedCommitted.every((p, i) => p === unmarkedReal[i]), `${unmarkedCommitted.length} listed, ${unmarkedReal.length} real${unmarkedCommitted.filter((p) => !unmarkedReal.includes(p)).length ? '; listed but marked: ' + unmarkedCommitted.filter((p) => !unmarkedReal.includes(p)).join(',') : ''}${unmarkedReal.filter((p) => !unmarkedCommitted.includes(p)).length ? '; real but not listed: ' + unmarkedReal.filter((p) => !unmarkedCommitted.includes(p)).join(',') : ''}`);
// The ratchet's direction: the live unmarked set has to stay INSIDE the committed baseline. Converting
// needs no edit; unmarking needs a visible one. The baseline is written once by hand and never by
// test/floors.mjs, which is what makes this check able to fail.
const baseline = fs.readFileSync(path.join(ROOT, 'test/unmarked-baseline.txt'), 'utf8').split('\n').filter(Boolean);
const outsideBaseline = unmarkedReal.filter((p) => !baseline.includes(p));
ok('no entry was unmarked that the baseline does not already list', outsideBaseline.length === 0, `${unmarkedReal.length} unmarked now, ${baseline.length} in the baseline${outsideBaseline.length ? '; new: ' + outsideBaseline.join(',') : ''}`);
ok('the unmarked set only shrinks: the baseline lists at least the live set', baseline.length >= unmarkedReal.length, `${baseline.length} baseline, ${unmarkedReal.length} live`);
const marked = suite.scripts.filter((s) => s.protocol !== undefined && s.protocol !== null);
const withFloor = marked.filter((s) => typeof s.assertions === 'number' || typeof s.cases === 'number');
ok('every marked entry carries its floor', withFloor.length === marked.length, `${withFloor.length} of ${marked.length}${marked.filter((s) => typeof s.assertions !== 'number' && typeof s.cases !== 'number').map((s) => s.path).length ? '; no floor: ' + marked.filter((s) => typeof s.assertions !== 'number' && typeof s.cases !== 'number').map((s) => s.path).join(',') : ''}`);
// (the marked-population floor was removed here for the same reason as the entry floor above)
// gate_self skips the prose parsers, so the set of files it applies to is pinned in the gate itself.
ok('the gate self-test set is exactly the two gate tests', GATE_SELF.size === 2 && ['tests/gate-formats.test.mjs', 'tests/gate-tap.test.mjs'].every((p) => GATE_SELF.has(p) && inSuite.has(p)), [...GATE_SELF].join(','));
// gate_self pins the SET; this pins the CONTENTS. A product assertion added to a gate self-test would be
// judged on exit status and the helper's count only - no identity, no canonical agreement - because that
// is what the flag buys. Both files import node builtins and test/ helpers and nothing else, so the rule
// is true today and costs one line to keep true.
const foreignImports = [];
for (const rel of GATE_SELF) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const specs = [...src.matchAll(/(?:from|require\(|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const spec of specs) {
    const okSpec = spec.startsWith('node:') || spec.startsWith('../test/') || spec.startsWith('./helpers/') || spec.startsWith('./');
    if (!okSpec) foreignImports.push(`${rel} -> ${spec}`);
  }
}
ok('the gate self-tests import nothing outside test/', foreignImports.length === 0, foreignImports.join(', '));
// A node:test file with no `assert.` at all reports "# tests 1, # pass 1" and clears every other rule.
// Counted here rather than reusing the tap block further down, which is defined after this point.
const tapFilesHere = suite.scripts.filter((s) => s.protocol === 'tap').map((s) => s.path);
const tapSitesHere = Object.fromEntries(tapFilesHere.map((rel) => [rel, (fs.readFileSync(path.join(ROOT, rel), 'utf8').match(/\bassert\./g) || []).length]));
const tapFloorsHere = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/tap-assert-floors.json'), 'utf8'));
ok('every node:test file has at least one assert. call site', tapFilesHere.length > 0 && tapFilesHere.every((rel) => tapSitesHere[rel] >= 1), tapFilesHere.filter((rel) => tapSitesHere[rel] === 0).join(','));
ok('and the per-file static floor is at least 1', tapFilesHere.length > 0 && tapFilesHere.every((rel) => (tapFloorsHere.files[rel] ?? 0) >= 1), tapFilesHere.filter((rel) => (tapFloorsHere.files[rel] ?? 0) < 1).join(','));
// The permission counts. `asserts_nothing` is the bypass once the branch is right: declare it, run a real
// flow, check nothing, stay green by design. So the number of entries using it may only fall, and the
// baseline lives in a file test/floors.mjs never writes.
const permBaseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/permissions-baseline.json'), 'utf8'));
const usesNothing = suite.scripts.filter((s) => s.asserts_nothing).map((s) => s.path);
const usesSkipped = suite.scripts.filter((s) => s.allow_skipped !== undefined).map((s) => s.path);
ok('no more entries declare asserts_nothing than the baseline allows', usesNothing.length <= permBaseline.asserts_nothing, `${usesNothing.length} using it, baseline ${permBaseline.asserts_nothing}${usesNothing.length ? ': ' + usesNothing.join(',') : ''}`);
ok('no more entries declare allow_skipped than the baseline allows', usesSkipped.length <= permBaseline.allow_skipped, `${usesSkipped.length} using it, baseline ${permBaseline.allow_skipped}${usesSkipped.length ? ': ' + usesSkipped.join(',') : ''}`);
const tapFloors = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/tap-assert-floors.json'), 'utf8'));
const tapSites = {};
for (const rel of suite.scripts.filter((s) => s.protocol === 'tap').map((s) => s.path)) {
  tapSites[rel] = (fs.readFileSync(path.join(ROOT, rel), 'utf8').match(/\bassert\./g) || []).length;
}
const shrank = Object.keys(tapFloors.files).filter((rel) => (tapSites[rel] ?? 0) < tapFloors.files[rel]);
const tapTotal = Object.values(tapSites).reduce((a, b) => a + b, 0);
ok('no node:test file lost assert. call sites', shrank.length === 0, shrank.map((r) => `${r}: ${tapSites[r] ?? 0} < ${tapFloors.files[r]}`).join(', '));
ok('the static assert. count is not below its floor', tapTotal >= tapFloors.total, `${tapTotal} call sites across ${Object.keys(tapSites).length} files, floor ${tapFloors.total}`);

// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran is
// unknown, not green. `gate.report()` prints the canonical line AND the ##GATE## line the harness checks
// against the printed assertions, so this file's count is now verified rather than typed.
gate.report();
process.exit(gate.state.failed ? 1 : 0);
