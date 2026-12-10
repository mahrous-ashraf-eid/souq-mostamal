// A node:test file does not print the suite's summary shape, so it is judged by its TAP block instead.
//
// Every capture below is the real output of `node --no-warnings --test-reporter=tap <file>` on this
// Node (v22.23.5), saved verbatim - stack traces and all - because the noise is the thing the parser has
// to ignore. The live spawn at the bottom re-runs the reporter, so a future Node changing the shape turns
// this file red instead of quietly changing what the gate accepts.
//
// Two shapes in the captures are the reason for two rules that look odd on their own:
//   - a describe() block prints "# tests 2" but only ONE column-0 "ok" line, the nested tests are
//     indented inside their parent. So the ok-line count is never compared to # tests.
//   - a todo test prints a column-0 "not ok ... # TODO" line while # fail stays 0. So a "not ok" line
//     carrying # TODO is not counted as a failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { judgeTap, parseTap } from '../test/gate-rules.cjs';
import gate from '../test/helpers/assert.cjs';

const ok = gate.assertion; // counted here, so the number is emitted by the same call that decided it

// Captured on Node v22.23.5, verbatim.
const CAP = {
 "flatpass": "TAP version 13\n# Subtest: adds\nok 1 - adds\n  ---\n  duration_ms: 0.527435\n  type: 'test'\n  ...\n# Subtest: subtracts\nok 2 - subtracts\n  ---\n  duration_ms: 0.098346\n  type: 'test'\n  ...\n1..2\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 7.054841\n",
 "flatfail": "TAP version 13\n# Subtest: adds\nok 1 - adds\n  ---\n  duration_ms: 0.470845\n  type: 'test'\n  ...\n# Subtest: subtracts\nnot ok 2 - subtracts\n  ---\n  duration_ms: 0.446858\n  type: 'test'\n  location: '/tmp/tapcap/flatfail.mjs:4:1'\n  failureType: 'testCodeFailure'\n  error: '1 == 3'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  expected: 3\n  actual: 1\n  operator: '=='\n  stack: |-\n    TestContext.<anonymous> (file:///tmp/tapcap/flatfail.mjs:4:34)\n    Test.runInAsyncScope (node:async_hooks:214:14)\n    Test.run (node:internal/test_runner/test:1047:25)\n    Test.processPendingSubtests (node:internal/test_runner/test:744:18)\n    Test.postRun (node:internal/test_runner/test:1173:19)\n    Test.run (node:internal/test_runner/test:1101:12)\n    async startSubtestAfterBootstrap (node:internal/test_runner/harness:296:3)\n  ...\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 8.978846\n",
 "nested": "TAP version 13\n# Subtest: outer\n    # Subtest: inner a\n    ok 1 - inner a\n      ---\n      duration_ms: 0.39619\n      type: 'test'\n      ...\n    # Subtest: inner b\n    ok 2 - inner b\n      ---\n      duration_ms: 0.081977\n      type: 'test'\n      ...\n    1..2\nok 1 - outer\n  ---\n  duration_ms: 1.12502\n  type: 'suite'\n  ...\n1..1\n# tests 2\n# suites 1\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 7.941183\n",
 "skipped": "TAP version 13\n# Subtest: runs\nok 1 - runs\n  ---\n  duration_ms: 0.508583\n  type: 'test'\n  ...\n# Subtest: skipped one\nok 2 - skipped one # SKIP not today\n  ---\n  duration_ms: 0.105874\n  type: 'test'\n  ...\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 13.239987\n",
 "todo": "TAP version 13\n# Subtest: runs\nok 1 - runs\n  ---\n  duration_ms: 0.54219\n  type: 'test'\n  ...\n# Subtest: todo one\nnot ok 2 - todo one # TODO later\n  ---\n  duration_ms: 0.482841\n  type: 'test'\n  location: '/tmp/tapcap/todo.mjs:4:1'\n  failureType: 'testCodeFailure'\n  error: '1 == 2'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  expected: 2\n  actual: 1\n  operator: '=='\n  stack: |-\n    TestContext.<anonymous> (file:///tmp/tapcap/todo.mjs:4:52)\n    Test.runInAsyncScope (node:async_hooks:214:14)\n    Test.run (node:internal/test_runner/test:1047:25)\n    Test.processPendingSubtests (node:internal/test_runner/test:744:18)\n    Test.postRun (node:internal/test_runner/test:1173:19)\n    Test.run (node:internal/test_runner/test:1101:12)\n    async startSubtestAfterBootstrap (node:internal/test_runner/harness:296:3)\n  ...\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 1\n# duration_ms 9.79709\n",
 "empty": "imported node:test and registered nothing\n",
 "exits": ""
};

const problems = (v) => v.problems.join(' | ');
const has = (v, needle) => v.problems.some((p) => p.includes(needle));

// --- 1. the plain green case ----------------------------------------------------------------------
{
  const v = judgeTap({ status: 0, text: CAP.flatpass });
  ok('a real flat passing run is green', v.ok === true, problems(v));
  ok('and its numbers come from the block, not from counting lines', v.block.tests === 2 && v.block.pass === 2 && v.okLines === 2);
}

// --- 2. a real failure ----------------------------------------------------------------------------
{
  const v = judgeTap({ status: 1, text: CAP.flatfail });
  ok('a real failing run is red', v.ok === false);
  ok('and the reason names the fail count', has(v, '# fail 1'), problems(v));
  ok('and names the column-0 not-ok line it saw', has(v, 'column-0 "not ok"'), problems(v));
}

// --- 3. describe(): the ok-line count does not match # tests, and that is not an error -------------
{
  const v = judgeTap({ status: 0, text: CAP.nested });
  ok('a real describe() run is green', v.ok === true, problems(v));
  ok('the ok-line count is smaller than # tests and is not compared to it', v.okLines === 1 && v.block.tests === 2, `okLines=${v.okLines} tests=${v.block.tests}`);
}

// --- 4. skip fails closed, and the escape is exact -------------------------------------------------
{
  const v = judgeTap({ status: 0, text: CAP.skipped });
  ok('a skipped test is red by default', v.ok === false && has(v, '# skipped 1 (allowed 0)'), problems(v));
  ok('the same shape is green when the entry allows exactly one skip', judgeTap({ status: 0, text: CAP.skipped, allowSkipped: 1 }).ok === true);
  // derived from the capture by changing one number: a second skip must not ride in on the first one's
  const two = CAP.skipped.replace('# skipped 1', '# skipped 2').replace('# tests 2', '# tests 3').replace('# pass 1', '# pass 1');
  ok('a second skip is red even with allow_skipped 1', judgeTap({ status: 0, text: two, allowSkipped: 1 }).ok === false);
}

// --- 5. todo is red, and its "not ok" line is not mistaken for a failure ---------------------------
{
  const v = judgeTap({ status: 0, text: CAP.todo });
  ok('a todo test is red', v.ok === false && has(v, '# todo 1'), problems(v));
  ok('and the # TODO line is not reported as a column-0 failure', !has(v, 'column-0 "not ok"'), problems(v));
  ok('the block still says fail 0, which is why that line had to be excluded', v.block.fail === 0 && v.notOkLines === 0);
}

// --- 6. a file that registers nothing, and a file that exits immediately ---------------------------
{
  const v = judgeTap({ status: 0, text: CAP.empty });
  ok('a file that imports node:test and registers nothing is red', v.ok === false && has(v, 'no TAP summary block'), problems(v));
  const e = judgeTap({ status: 0, text: CAP.exits });
  ok('a file that exits 0 before the runner engages is red', e.ok === false && has(e, 'no TAP summary block'), problems(e));
}

// --- 7. dead shapes built from a real block -------------------------------------------------------
{
  const trunc = CAP.flatpass.replace('# todo 0\n', '');
  ok('a block missing one of the six lines is red', judgeTap({ status: 0, text: trunc }).ok === false);

  const indented = CAP.flatpass.split('\n').map((l) => (l.startsWith('# ') ? '  ' + l : l)).join('\n');
  ok('a block that is not at column 0 is red', judgeTap({ status: 0, text: indented }).ok === false);

  const dup = CAP.flatpass + '# tests 2\n';
  ok('a duplicated # tests line is red', judgeTap({ status: 0, text: dup }).ok === false);

  const bad = CAP.flatpass.replace('# pass 2', '# pass 1');
  const v = judgeTap({ status: 0, text: bad });
  ok('a block that does not add up is red', v.ok === false && has(v, 'does not add up'), problems(v));

  const exit1 = judgeTap({ status: 1, text: CAP.flatpass });
  ok('exit 1 is red even when the block is green', exit1.ok === false && has(exit1, 'exit 1'), problems(exit1));
}

// --- 8. live spawn: the same argv the harness uses ------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-tap-'));
const write = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
const live = (file) => {
  const r = spawnSync(process.execPath, ['--no-warnings', '--test-reporter=tap', file], { encoding: 'utf8' });
  return { status: r.status, text: `${r.stdout || ''}${r.stderr || ''}` };
};
{
  const greenFile = write('green.mjs', "import test from 'node:test';\nimport assert from 'node:assert';\ntest('a', () => assert.equal(1, 1));\ntest('b', () => assert.equal(2, 2));\n");
  const g = live(greenFile);
  const gv = judgeTap(g);
  ok('the live reporter run parses as green with its real numbers', gv.ok === true && gv.block.tests === 2, `${problems(gv)} status=${g.status}`);

  const redFile = write('red.mjs', "import test from 'node:test';\nimport assert from 'node:assert';\ntest('a', () => assert.equal(1, 2));\n");
  const r = live(redFile);
  const rv = judgeTap(r);
  ok('the live failing run is red and says # fail 1', rv.ok === false && has(rv, '# fail 1'), problems(rv));

  const deadFile = write('dead.mjs', "import test from 'node:test';\n");
  const d = live(deadFile);
  const dv = judgeTap(d);
  ok('the live file that registers nothing is red, not green on exit 0', d.status === 0 && dv.ok === false && has(dv, 'no TAP summary block'), `status=${d.status} ${problems(dv)}`);
}
fs.rmSync(dir, { recursive: true, force: true });

// --- 9. structural: the harness and the suite must stay wired to this ---------------------------------
{
  const harness = fs.readFileSync(path.join(process.cwd(), 'test', 'with-server.cjs'), 'utf8');
  ok('the harness judges tap entries with judgeTap', /const verdict = tapEntry\n\s+\? \(\(\) => \{\n\s+const v = judgeTap\(/.test(harness));
  ok('and pins the tap reporter in the argv', /\['--test-reporter=tap'\]/.test(harness));
  ok('and only for entries flagged tap', /entry\.protocol === 'tap' \? \['--test-reporter=tap'\] : \[\]/.test(harness));

  const suite = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'test', 'suite.json'), 'utf8'));
  const flagged = suite.scripts.filter((s) => s.protocol === 'tap');
  // Anchored to the start of a line: a file that merely CONTAINS the text "node:test" inside a string -
  // this file does, it writes such files to disk - is not a node:test file. The first version of this
  // check was unanchored and flagged this very file, which is how the anchor got here.
  const NODE_TEST_IMPORT = /^[ \t]*(import\s[^\n]*from\s+['"]node:test['"]|(?:const|let|var)\s[^\n]*require\(\s*['"]node:test['"]\s*\))/m;
  const isNodeTest = (p) => { try { return NODE_TEST_IMPORT.test(fs.readFileSync(path.join(process.cwd(), p), 'utf8')); } catch { return false; } };
  ok('every entry flagged tap really is a node:test file', flagged.every((s) => isNodeTest(s.path)), flagged.filter((s) => !isNodeTest(s.path)).map((s) => s.path).join(','));
  const unflagged = suite.scripts.filter((s) => s.protocol !== 'tap' && isNodeTest(s.path));
  ok('and no node:test file in the suite is left unflagged', unflagged.length === 0, unflagged.map((s) => s.path).join(','));
  // This used to assert `flagged.length === 20` - a number typed into the test. When four more node:test
  // files joined the suite it went red for being out of date rather than for anything being wrong, and a
  // number typed here also cannot notice a tap file that quietly disappears. What it checks now is the
  // relationship: every flagged entry exists on disk, and the flagged set is exactly the node:test files
  // the suite holds. A vanished tap file fails the existence check; a tap file that stops importing
  // node:test fails the "really is a node:test file" check above.
  ok('every entry flagged tap still exists on disk', flagged.every((s) => fs.existsSync(path.join(process.cwd(), s.path))), flagged.filter((s) => !fs.existsSync(path.join(process.cwd(), s.path))).map((s) => s.path).join(','));
  ok('and the flagged set is every node:test file the suite holds', flagged.length === suite.scripts.filter((s) => isNodeTest(s.path)).length, `flagged=${flagged.length}`);
}

gate.report();
process.exit(gate.failed ? 1 : 0);
