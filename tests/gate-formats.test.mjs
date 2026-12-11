// The gate's failure check is a rule, and a rule that narrows silently protects nothing.
//
// QA broke it by printing a failure word and exiting 0 behind a green summary line: "FAIL: the thing
// broke" counted as one assertion and ALL SCRIPTS PASSED, and so did "FAILED the thing", "✘" (U+2718,
// heavy ballot X), "NOT OK" and "×". Only "FAIL" plus a space, "✗" (U+2717) and "HOLE" were caught.
// This drives the real judge() - the one the harness calls - with every one of those formats, so a
// future narrowing of the pattern turns this file red instead of letting a probe through.
import fs from 'node:fs';
import path from 'node:path';
import { judge, parseAssertions, CROSSES } from '../test/gate-rules.cjs';

let pass = 0, fail = 0;
import gate from '../test/helpers/assert.cjs';
const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

const GREEN_TAIL = '\nSUMMARY passed=1 failed=0\n';
const verdictOf = (line, status = 0) => judge({ status, text: line + GREEN_TAIL });

// --- every failure format QA used, and the neighbours of each -------------------------------------
// Each line is a probe that prints a failure and exits 0 behind a green summary: the gate must be red.
const FAIL_FORMATS = [
  'FAIL the thing broke',            // the only form the old check caught, kept as a baseline
  'FAIL: the thing broke',           // QA: counted as one assertion, all scripts passed
  'FAILED the thing',
  'FAILED - the thing',
  'FAILURE the thing',
  'fail the thing',                  // lower case must not slip past a case-sensitive check
  'Fail: the thing',
  '   FAILED the thing',             // indented
  '[FAIL] the thing',                // a verdict inside decoration (security team)
  '**FAIL** the thing',              // ...and in bold markdown
  '1. FAIL the thing',               // ...and behind a list number
  'check 4 ✗',
  'test 3 FAILED',                   // failure word as the LAST token
  'FAILED(x)',                       // starts with the word, no space
  'FAIL_the_thing',                  // an underscore is not a letter boundary
  'FAILURES=3',                      // a count that is not zero (security team)
  'FAILURES: 3',
  'ERRORS=2',
  '✘ the thing',                     // U+2718 heavy ballot X (QA)
  '✗ the thing',                     // U+2717 ballot X
  '× the thing',                     // U+00D7 multiplication sign (QA)
  '✖ the thing',                     // U+2716
  '✕ the thing',                     // U+2715
  '❌ the thing',                     // U+274C (security team)
  '❎ the thing',                     // U+274E
  '⚠ the thing',                     // U+26A0
  'NOT OK the thing',                // QA
  'not ok 1 - the thing',            // TAP's failure line
  'ERROR the thing',
  'error: the thing',
  'HOLE the thing',
  'BROKEN the thing',
  '\u001b[31mFAIL\u001b[0m the thing',   // ANSI red, as a terminal prints it
  '\u001b[31mFAILED\u001b[0m the thing',
  '\u001b[31m✗\u001b[0m the thing',
  // QA's second pass, run against the tree after rule 4. The first three were already dead and are kept
  // as baselines; the rest were green and are the reason the rules below them exist.
  'holes: 3',                          // already red before this pass, kept so it stays that way
  '3 holes of 76',                     // already red
  'failed=1',                          // already red: a summary that declares a failure is a failure
  '1 of 2 checks passed',              // was GREEN: fewer passed than ran, and nothing read the numbers
  'ERR the thing',                     // was GREEN: ERR was not a word in the set
  'AssertionError [ERR_ASSERTION]: the thing',   // was GREEN: node:assert's own output shape
  'ERR_ASSERTION',                     // the bare code name, no message
  'Uncaught exception: boom',          // was GREEN: a script that dies prints this and nothing else
  'Unhandled rejection: boom',         // was GREEN, same reason
  '21 passed, 1 failed',               // the count line, failing half
];
for (const line of FAIL_FORMATS) {
  const v = verdictOf(line);
  ok(`counts as a failure: ${line.replace(/[✗✘×✖✕]/g, 'U+2717-class glyph').slice(0, 34)}`, v.ok === false && v.printedFails.length === 1, `ok=${v.ok} fails=${v.printedFails.length}`);
}

// --- and the shapes that must stay green ----------------------------------------------------------
const GREEN_FORMATS = [
  ['PASS a thing', 'PASS line'],
  ['[PASS] a thing', 'PASS inside decoration'],
  ['passed a thing', 'lower-case pass'],
  ['✓ a thing', 'tick U+2713'],
  ['ok 1 - a thing', 'TAP pass'],
  ['BLOCKED GET /api/auth/login (rate limited)', 'redteam BLOCKED means the attack was blocked, not a failure'],
  ['page errors 0', 'an assertion NAME containing the word error, followed by a bare number: a label, not a verdict'],
  ['PASS a path that is not on disk is refused, not stored broken', 'a real assertion name in the tree that ends in a failure word'],
  ['PASS verify brute force -> 429 after 5 fails', 'the second real one: a pass marker beats word matching'],
  ['PASS page errors 0', 'same, behind a PASS'],
  ['ok 2 - no errors in log', 'TAP pass whose name contains the word errors'],
  ['FAILURES=0', 'a plural count of zero'],
  ['failures: 0', 'a count of zero is not a failure word'],
  ['errors: none', 'same, with the plural'],
  ['0 failures in 3 checks', 'zero stated before the word'],
  ['failed=0', 'a summary fragment'],
  // Added with the count-line rules: these two were red for one afternoon after the last-token rule
  // landed, and a green script in the suite proved it. A count line is read by its numbers.
  ['21 passed, 0 failed', "the suite's own green summary: its last word is a failure word, its number is 0"],
  ['2 of 2 checks passed', 'all the checks that ran passed'],
  ['PASS the handler turns AssertionError into 400', 'a pass marker beats the node-crash phrase'],
  ['PASS no unhandled rejection during the sweep', 'same, for the rejection phrase'],
  ['checked the errata list', 'ERR is a word only, not a prefix: errata is not an error'],
  // Security's false positives on 36 healthy scripts, 10 Dec.
  ['BLOCKED 100KB message does not fail (truncated) -> 201', 'a redteam line saying the attack was blocked is not a verdict against us'],
  ['BLOCKED the thing broke', 'and it holds when the attack name carries a failure word'],
  ['# Subtest: a failed WhatsApp send falls back to SMS and says so', 'a TAP test NAME is prose, not an assertion'],
  ['  # Subtest: a migration that fails leaves the database on the version it was on', 'same, indented'],
];
for (const [line, why] of GREEN_FORMATS) {
  const v = verdictOf(line);
  ok(`stays green: ${why}`, v.ok === true, `ok=${v.ok} fails=${v.printedFails.map((f) => f.name).join('|')}`);
}

// --- the verdict around the printed lines ---------------------------------------------------------
ok('a green summary line cannot rescue a printed failure', verdictOf('FAILED the thing').ok === false);
ok('a failing summary line alone is red', judge({ status: 0, text: 'SUMMARY passed=3 failed=1' }).ok === false);
ok('exit 1 is red even with a green summary', judge({ status: 1, text: 'SUMMARY passed=1 failed=0' }).ok === false);
ok('a script that states no number at all is unknown, not green', judge({ status: 0, text: 'all good here' }).ok === false);
ok('zero assertions with a stated reason is green', judge({ status: 0, text: 'SUMMARY passed=0 failed=0 reason="no UI to measure"' }).ok === true);
ok('zero assertions with no reason is not green', judge({ status: 0, text: 'SUMMARY passed=0 failed=0' }).ok === false);
// The reason must be ON the summary line. Before 10 Dec any output containing "reason=" anywhere switched
// this rule off, and test/run.js came back green with a zero summary because of it.
// The second line is deliberate: it carries "reason=" but is not itself a failure line, so the only
// thing that can make this red is the rule under test.
ok('a reason somewhere else in the output does not excuse zero assertions',
  judge({ status: 0, text: 'SUMMARY passed=0 failed=0\nnote: reason=unknown\n' }).ok === false);
ok('a reason on the summary line does', judge({ status: 0, text: 'SUMMARY passed=0 failed=0 reason="no UI to measure"' }).ok === true);
// The combination QA reported: a green summary line printed next to a count that says otherwise. Each of
// these printed one failing line and one green SUMMARY, and the summary was read first.
// A stated fail count with no "# pass" beside it: caught by the summary read, not as a printed line, so
// it is asserted here rather than in FAIL_FORMATS (which requires exactly one printed failure).
ok('a lone "# fail 1" is red', judge({ status: 0, text: '# fail 1' + GREEN_TAIL }).ok === false);
for (const line of ['holes: 3', '3 holes of 76', 'failed=1', '1 of 2 checks passed']) {
  ok(`a green SUMMARY cannot rescue "${line}"`, judge({ status: 0, text: line + GREEN_TAIL }).ok === false);
}

// --- structural: the harness must be using this module, not a copy of it --------------------------
const harness = fs.readFileSync(path.join(process.cwd(), 'test', 'with-server.cjs'), 'utf8');
ok('the harness requires the tested module', /require\('\.\/gate-rules\.cjs'\)/.test(harness));
// This measured the shape of the judge() call, and that shape changed on purpose when node:test entries
// started being judged by judgeTap: the call is now one branch of a ternary. The decision it protects is
// the same - the harness must take its verdict from this module, passing the gate for protocol entries -
// so the assertion moves with it rather than being deleted.
// The call grew two fields when the count rules tightened: `asserts_nothing` (the entry's committed
// reason for a script that asserts nothing) and `gate_self` (a test of the gate is not judged by the
// prose parsers). The assertion measures the same decision as before - that the harness hands the gate
// facts to judge() and takes its verdict from it - so it moves with the call, and says why (§14.1).
ok('and takes its verdict from judge()', /judge\(\{ status: result\.status, text: output, gate: protocolEntry \? \{ script, nonce: gateNonce, asserts_nothing: entry\.asserts_nothing \|\| null \} : null \}\)/.test(harness) && /const ok = verdict\.ok;/.test(harness));

// The executed total is the number the owner reads, and it must not count a converted script twice: such
// a script prints its PASS lines and states the same number in its gate line, and the identity check
// compares them rather than adding them. This was wrong on the tree - test/guards.mjs reported 120
// executed for its 60 assertions - so it is asserted at the line that builds the total, not at the
// number that came out of it (§14.1: the assertion moves with the decision, it is not deleted).
ok('the executed total takes each script from exactly one side', /const executedCount = printedUngated \+ statedCount;/.test(harness) && /const printedUngated = results\.filter\(\(r\) => !\(r\.stated && r\.stated\.shape === '##GATE##'\)\)/.test(harness));
ok('and takes a node:test entry from judgeTap(), with the tap reporter pinned', /judgeTap\(\{ status: result\.status, text: output, allowSkipped: entry\.allow_skipped \|\| 0 \}\)/.test(harness) && /--test-reporter=tap/.test(harness));
ok('the cross class still covers every glyph QA tried', ['✗', '✘', '×', '✖', '✕'].every((g) => CROSSES.includes(g)), CROSSES);
ok('and parseAssertions is the one being exported and used', typeof parseAssertions === 'function' && parseAssertions('FAILED x').length === 1);

gate.report();
process.exit(fail ? 1 : 0);
