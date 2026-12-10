// The gate's reading of a script's own output, kept in one place so it can be tested.
//
// This lives apart from with-server.cjs because the failure check is a security-relevant rule: a probe
// that prints a failure and exits 0 must never come out green, and a rule nobody can test is a rule
// that silently narrows. tests/gate-formats.test.mjs drives judge() with every format QA used.
//
// Shapes the suite grew up with: PASS/FAIL lines, tick/cross lines, and node:test's TAP. All three are
// read here instead of asking anyone to rewrite their assertions.
const CROSSES = '✗✘×✖✕❌❎⚠';
const TICKS = '✓✔✅';
const ANSI = /\x1b\[[0-9;]*m/g;

// Decoration a script may put in front of a verdict: "[FAIL] x", "**FAIL** x", "1. FAIL x", "- FAIL x".
const stripDecoration = (line) => {
  let l = line;
  for (let i = 0; i < 4; i++) {
    const next = l.replace(/^\s*(\[[^\]]{0,20}\]|\*\*|\d+\.|[-*•>])\s*/, '');
    if (next === l) break;
    l = next;
  }
  return l;
};

// The rule, in three parts (decided by the owner after "anywhere in the line" turned a green script red):
//   1. strip ANSI, then strip leading decoration: brackets, bold markers, a dash, a bullet, and a
//      leading digit followed by "." or ")".
//   2. a failure word starts with FAIL / FAILED / FAILURE / ERROR / HOLE / BROKEN, or the pair NOT OK,
//      case-insensitive. It is a failure when it is the FIRST token, when it is the LAST token, or when
//      the next token is not a bare number. It is never a failure when the next token is a number:
//      then it is a label describing a count ("page errors 0"), not a verdict.
//   3. a plural count (failures|errors|holes) with = or : and a number above zero is a failure, and
//      with zero is not. A crossing symbol counts wherever it appears, because a symbol cannot be part
//      of an assertion's name.
// So "test 3 FAILED" (last token) and "check 4 ✗" (symbol) are failures, while "page errors 0",
// "failures: 0", "errors: none" and "0 failures in 3 checks" stay green.
const FAIL_WORD_START = /^(fail|failed|failure|error|hole|broken)/i;
const ZERO_COUNT = /\b(?:0|zero|none|no)\s+(?:failures?|errors?|holes?|problems?)\b|\b(?:failures?|errors?|holes?|problems?)\s*[:=]?\s*(?:0|none)\b|\b(?:failed|errors?)\s*=\s*0\b/i;
// A line that says how many passed and how many failed is a COUNT line, judged by its numbers, never by
// its last word. Added 10 Dec: the last-token rule turned the suite's own green summary "21 passed,
// 0 failed" into a failure, so a script that was green read red. Same shape, both directions.
const SUM_PASS_FAIL = /(\d+)\s+(?:passed|pass)\b[,\s]+(\d+)\s+(?:failed|fail)\b/i;
// "1 of 2 checks passed" claims fewer passed than ran. That is a failure however the rest reads, and it
// used to pass because nothing looked at the numbers unless a summary line was missing.
const SUM_OF_PASSED = /(\d+)\s+of\s+(\d+)\s+(?:checks|assertions|tests|expectations|scripts)\b[^.]*?(passed|pass|ok|failed|fail)\b/i;
// node's own failure shapes. A script that uses assert directly and dies prints one of these and nothing
// else, so without them a failed assertion reads green - the most dangerous shape QA found.
const FATAL_PHRASE = /\b(assertionerror|assertion failed|assertion failure|err_assertion|uncaught exception|uncaughtexception|unhandled rejection|unhandledrejection)\b/i;
const CROSS_ANYWHERE = new RegExp(`[${CROSSES}]`);
const TICK_ANYWHERE = new RegExp(`[${TICKS}]`);
const TAP_OK = /^ok\s+\d+\s+-\s+(.*?)\s*$/i;
// brackets and bold are decoration, not text: "[FAIL] x" and "**FAIL** x" start with FAIL once they
// are flattened, and so does "1. FAIL x"
const flatten = (line) => line.replace(/[[\]*`]/g, ' ').replace(/^\s*[-–>•]\s*/, '').replace(/^\s*\d+[.)]\s*/, '').replace(/\s+/g, ' ').trim();

// RULE 4, and it goes first: a line that begins with an explicit pass marker is never a failure line.
// After stripping ANSI and decoration, if the first token is PASS (or PASSED/OK/SUCCESS) or the line
// opens with a tick, the line is green and no further scan applies. The harness's own assertion
// vocabulary takes precedence over word matching. Two real names in the tree need this:
// "PASS a path that is not on disk is refused, not stored broken" and
// "PASS verify brute force -> 429 after 5 fails" - both end in a failure word.
// BLOCKED joined the pass markers on 10 Dec (security team): a redteam line that says the attack was
// blocked is a statement about the attack, not a verdict against us, whatever the attack is named.
// "BLOCKED 100KB message does not fail (truncated) -> 201" was red because "fail" sat mid-line.
const PASS_MARKER = /^(pass|passed|ok|success|blocked)(?![A-Za-z0-9])/i;

const isFailureLine = (line) => {
  const marked = flatten(line);
  if (PASS_MARKER.test(marked)) return false;
  if (new RegExp(`^[${TICKS}]`).test(line.trim())) return false;
  if (CROSS_ANYWHERE.test(line)) return true;
  const flat = flatten(line);
  if (ZERO_COUNT.test(flat)) return false;
  // count lines, by their numbers
  const sp = SUM_PASS_FAIL.exec(flat);
  if (sp) return Number(sp[2]) > 0;
  const so = SUM_OF_PASSED.exec(flat);
  if (so) return Number(so[1]) < Number(so[2]);
  // node's own crash shapes
  if (FATAL_PHRASE.test(flat)) return true;
  const tokens = flat.split(' ').filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    if (/^not$/i.test(tokens[i]) && /^ok/i.test(tokens[i + 1] || '')) return true;
    // "ERR" on its own is how a C-ish or shell-ish line reports a failure; it is not a prefix rule
    // because "errata" and "errands" are words. ERR/ERRS only.
    if (!FAIL_WORD_START.test(tokens[i]) && !/^errs?$/i.test(tokens[i])) continue;
    const next = tokens[i + 1];
    if (next === undefined) return true;
    if (i === 0) return true;
    if (!/^\d+$/.test(next)) return true;
  }
  return false;
};

const parseAssertions = (text) => {
  const out = [];
  for (const raw of String(text).replace(ANSI, '').split('\n')) {
    // A line that begins with # is a heading or a machine line, never an assertion. TAP prints test
    // names as "# Subtest: a failed WhatsApp send falls back to SMS", and those names are prose that can
    // contain any failure word. The tap block's own numbers are read by parseSummaryAssertions/judgeTap,
    // and the ##GATE## line by parseGate, so nothing is lost by skipping them here.
    if (/^\s*#/.test(raw)) continue;
    const line = raw.replace(/\s+#\s.*$/, '');
    const bare = stripDecoration(line);
    const flat = flatten(line);
    let m;
    if ((m = TAP_OK.exec(bare))) { out.push({ name: m[1] || '(unnamed test)', ok: true }); continue; }
    if ((m = /^(pass|passed|ok|success)\b\s*[:\-–]?\s*(.*)$/i.exec(flat)) && !isFailureLine(line)) {
      out.push({ name: m[2] || '(unnamed assertion)', ok: true }); continue;
    }
    if (TICK_ANYWHERE.test(line) && !isFailureLine(line)) {
      out.push({ name: line.replace(new RegExp(`[${TICKS}]`, 'g'), '').trim() || '(unnamed assertion)', ok: true }); continue;
    }
    if (isFailureLine(line)) { out.push({ name: flat.slice(0, 160) || '(unnamed failure)', ok: false }); continue; }
  }
  return out;
};

// A script that prints one summary line instead of one line per assertion ("26 passed, 0 failed",
// "0 holes of 76", node:test's "# pass 3 / # fail 0") is counted in its own bucket: a number a script
// states about itself is not the same evidence as a line per assertion, and adding them would hide that.
const parseSummaryAssertions = (text) => {
  const head = String(text).slice(-4000);
  const found = [];
  let m;
  // rest: the remainder of the summary LINE. The zero-assertion rule needs to know whether the reason is
  // on this line, not whether the word "reason=" appears anywhere in the script's output - a script that
  // prints reason= inside an assertion name or an error body used to switch that rule off entirely.
  if ((m = /SUMMARY\s+passed=(\d+)\s+failed=(\d+)([^\n]*)/i.exec(head))) found.push({ count: Number(m[1]) + Number(m[2]), failed: Number(m[2]), rest: m[3] || '', shape: `SUMMARY passed=${m[1]} failed=${m[2]}` });
  if ((m = /(\d+)\s+pass[,\s]+(\d+)\s+fail\b/i.exec(head))) found.push({ count: Number(m[1]) + Number(m[2]), failed: Number(m[2]), shape: `${m[1]} pass ${m[2]} fail` });
  if ((m = /(\d+)\s+passed[,\s]+(\d+)\s+failed/i.exec(head))) found.push({ count: Number(m[1]) + Number(m[2]), failed: Number(m[2]), shape: `${m[1]} passed, ${m[2]} failed` });
  const hp = /#\s*pass\s+(\d+)/i.exec(head), hf = /#\s*fail\s+(\d+)/i.exec(head);
  if (hp && hf) found.push({ count: Number(hp[1]) + Number(hf[1]), failed: Number(hf[1]), shape: `# pass ${hp[1]} / # fail ${hf[1]}` });
  // A "# fail N" with no "# pass" beside it is still a stated failure count, and parseAssertions skips #
  // lines as headings, so without this it would be the one count nobody reads.
  if (hf && !hp && Number(hf[1]) > 0) found.push({ count: Number(hf[1]), failed: Number(hf[1]), shape: `# fail ${hf[1]}` });
  if ((m = /(\d+)\s+of\s+(\d+)\s+(?:checks|assertions|tests|scripts|expectations)\b/i.exec(head))) found.push({ count: Number(m[2]), failed: Number(m[2]) - Number(m[1]), shape: `${m[1]} of ${m[2]}` });
  if ((m = /(\d+)\s+(?:holes|failures|problems)\s+(?:of|in)\s+(\d+)/i.exec(head))) found.push({ count: Number(m[2]), failed: Number(m[1]), shape: `${m[1]} holes of ${m[2]}` });
  if (!found.length) return { count: 0, failed: 0, shape: null, shapes: [], rest: '' };
  // Every stated count in the tail is read, not just the first shape that matches. On 10 Dec a green
  // SUMMARY line was chosen over a "# fail 1" beside it, which is the same "green line rescues a stated
  // failure" family the owner flagged. The shape reported is the highest-priority one found; the number
  // of failures is the worst any of them states, because a script that says 1 anywhere has failed.
  const worst = Math.max(...found.map((f) => f.failed));
  return { count: found[0].count, failed: worst, shape: found[0].shape, shapes: found.map((f) => f.shape), rest: found[0].rest || '' };
};

// The machine-readable count a converted script emits through test/helpers/assert.cjs. Exactly one line:
//   ##GATE## {"v":1,"script":"tests/x.test.mjs","nonce":"...","asserted":12,"failed":0}
// The nonce is a freshness marker (a stale log or a copied line fails), NOT a forgery defence: a script
// that lies about its own assertions still lies. What the line buys is that the number comes from the
// same call that decided each assertion instead of being typed into a summary by hand.
const parseGate = (text) => String(text).split('\n').filter((l) => l.startsWith('##GATE## ')).map((l) => {
  try { const g = JSON.parse(l.slice(9)); return g && typeof g === 'object' ? g : { malformed: true }; } catch { return { malformed: true }; }
});

// The verdict for one script: exit status plus what it printed.
// - a printed failure line fails it even when it exited 0
// - a summary line that states failures fails it
// - a script that states no number at all is unknown, and unknown is not green
// - zero assertions is not a pass: SUMMARY passed=0 failed=0 needs reason="..."
// The one shape a converted script may use to state its count in prose, anchored whole at column 0.
// The false positive that killed the first version of this rule was never "the prose is read": it was
// that parseSummaryAssertions accepts six loose shapes anywhere in the last 4000 characters, so fixture
// text shaped like "3 passed, 3 failed" decided a verdict. This reads one line and nothing else.
const parseCanonicalSummary = (text) => {
  const all = String(text).match(/^SUMMARY passed=(\d+) failed=(\d+)\s*$/gm) || [];
  // exactly one: two canonical lines and the first would decide, which is the same defect as trusting a
  // stale log. The ##GATE## line already requires exactly one, so this one does too.
  if (all.length === 0) return null;
  if (all.length > 1) return { ambiguous: all.length };
  const m = /^SUMMARY passed=(\d+) failed=(\d+)\s*$/.exec(all[0]);
  return { passed: Number(m[1]), failed: Number(m[2]) };
};

// The two gate self-tests. This lives in the gate, not in suite.json, so marking a third file means
// editing the gate rather than a data file: the flag skips the prose parsers entirely, and a stray mark
// in a data file would be a silent hole in a converted script.
const GATE_SELF = new Set(['tests/gate-formats.test.mjs', 'tests/gate-tap.test.mjs']);

const judge = ({ status, text, gate = null }) => {
  const assertions = parseAssertions(text);
  const summary = parseSummaryAssertions(text);
  const gates = parseGate(text);
  const printedFails = assertions.filter((a) => !a.ok);

  // A test OF the gate is not an ordinary child of the gate: its fixtures are failure-shaped lines and
  // summary-shaped prose, so every prose parser reads the test data as a verdict. It is judged on exit
  // status and its own ##GATE## line only. This is the honest scoping - the alternative is widening the
  // parsers every time a fixture collides with a rule, which is how a gate stops meaning anything.
  if (gate && GATE_SELF.has(gate.script)) {
    let p = null;
    if (gates.length !== 1) p = `it printed ${gates.length} ##GATE## lines, expected exactly one`;
    else {
      const g = gates[0];
      if (g.malformed) p = 'the ##GATE## line is not valid JSON';
      else if (g.script !== gate.script) p = `##GATE## says script ${JSON.stringify(g.script)}, the plan says ${JSON.stringify(gate.script)}`;
      else if (g.nonce !== gate.nonce) p = 'the ##GATE## nonce does not match this run: a stale or copied line';
      else if (g.failed !== 0) p = `the helper counted ${g.failed} failed assertion(s)`;
    }
    return { ok: status === 0 && !p, assertions, printedFails, summary, saysNothing: false, saysZeroWithNoReason: false, gates, gateProblem: p, gateSelf: true };
  }

  // A converted script is judged on the line the helper wrote, not on the summary it typed. Red in both
  // directions: a count above the printed lines means an assertion was counted without a line, and a
  // count below them means lines were printed outside the helper.
  let gateProblem = null;
  if (gate) {
    if (gates.length === 0) gateProblem = 'it did not report through the assertion helper (no ##GATE## line)';
    else if (gates.length > 1) gateProblem = `it printed ${gates.length} ##GATE## lines, expected exactly one`;
    else {
      const g = gates[0];
      if (g.malformed) gateProblem = 'the ##GATE## line is not valid JSON';
      else if (g.script !== gate.script) gateProblem = `##GATE## says script ${JSON.stringify(g.script)}, the plan says ${JSON.stringify(gate.script)}`;
      else if (g.nonce !== gate.nonce) gateProblem = 'the ##GATE## nonce does not match this run: a stale or copied line';
      // Both directions, written down so nobody re-derives them:
      //   asserted === 0 is red unless the ENTRY says why (a reviewed fact in suite.json, not a reason
      //   the script writes at run time), and asserted >= 1 with no canonical SUMMARY line is red by the
      //   identity: the helper counted assertions, so the script must state the same number in prose.
      else if (g.asserted === 0) {
        // the identity still applies at zero: an entry that claims to assert nothing while printing
        // 500 passing lines is a contradiction, not a reason
        if (assertions.length > 0) gateProblem = `it counted no assertions but printed ${assertions.length} assertion lines`;
        else if (!gate.asserts_nothing) gateProblem = 'it counted no assertions and test/suite.json does not say why (add "asserts_nothing" to the entry, with the reason)';
      }
      else if (g.asserted > assertions.length) gateProblem = `the helper counted ${g.asserted} assertions but only ${assertions.length} lines were printed: an assertion was counted without a line`;
      else if (g.asserted < assertions.length) gateProblem = `it printed ${assertions.length} assertion lines but the helper counted ${g.asserted}: lines were printed outside the helper`;
      else if (g.failed !== 0) gateProblem = `the helper counted ${g.failed} failed assertion(s)`;
      else {
        const canon = parseCanonicalSummary(text);
        if (!canon) gateProblem = `the helper counted ${g.asserted} assertions but the script printed no canonical SUMMARY line (whole line, column 0: SUMMARY passed=N failed=M)`;
        else if (canon.ambiguous) gateProblem = `it printed ${canon.ambiguous} canonical SUMMARY lines, expected exactly one`;
        else if (canon.failed !== 0) gateProblem = `the SUMMARY line states ${canon.failed} failure(s): a counter that incremented with nothing printed still has to fail`;
        else if (canon.passed + canon.failed !== g.asserted) gateProblem = `the SUMMARY line says ${canon.passed} passed + ${canon.failed} failed but the helper counted ${g.asserted}`;
      }
    }
  }

  // The reason has to be ON the summary line. Scanning the whole output let any script print reason=
  // anywhere and switch this rule off: test/run.js printed a zero summary and came back green because of
  // it (10 Dec, the fixture run). Found by reading the harness's own verdict, not by reading the code.
  const countedByHelper = !!(gate && gates.length === 1 && !gates[0].malformed && (gates[0].asserted > 0 || gate.asserts_nothing));
  // "Zero with no reason" is about a script that states its own zero. When the helper counted - including
  // the asserted===0 case the suite has vouched for with asserts_nothing - the gate branch above is what
  // judges it, so this rule must not fire a second time on the same line.
  const saysZeroWithNoReason = !countedByHelper && summary.shape && summary.count === 0 && !/reason=\S/i.test(summary.rest || '');
  const saysNothing = (!summary.shape && assertions.length === 0 && !countedByHelper) || saysZeroWithNoReason;
  // A converted script is judged on the line the helper wrote and the canonical line it prints, never on
  // a loose prose shape: `gateProblem` carries every rule for it, including the identity and the two
  // directions above. Everything else is judged the way it always was.
  const ok = status === 0 && printedFails.length === 0 && (gate ? !gateProblem : (summary.failed || 0) === 0) && !saysNothing && !gateProblem;
  return { ok, assertions, printedFails, summary, saysNothing, saysZeroWithNoReason, gates, gateProblem };
};


// ---- node:test, through the tap reporter ---------------------------------------------------------
// Pinned with --test-reporter=tap because the default reporter is chosen by whether stdout is a TTY,
// and in the harness it always is a pipe: a future Node changing that heuristic would silently change
// the shape the gate reads.
//
// Column 0 only. With describe(), the tap reporter INDENTS subtest lines inside their parent, so a
// nested file with "# tests 3" prints one column-0 "ok" line and two indented ones - which is why the
// ok-line count is never compared to # tests. It is used for two things only: zero column-0 "not ok"
// lines, and at least one column-0 "ok" line.
const TAP_KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

const parseTap = (text) => {
  const lines = String(text).split('\n');
  const block = {}, seen = {};
  for (const l of lines) {
    const m = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(l);
    if (m) { block[m[1]] = Number(m[2]); seen[m[1]] = (seen[m[1]] || 0) + 1; }
  }
  const okLines = lines.filter((l) => /^ok \d+ - /.test(l)).length;
  // A column-0 "not ok" that carries "# TODO" is a todo, not a failure: the reporter prints todo tests
  // as "not ok N - name # TODO reason" while counting them in # todo and leaving # fail at 0. Counting
  // that line as a failure would report a fail the summary does not have. Todo is red on its own line
  // above, so this only keeps the message honest.
  const notOkLines = lines.filter((l) => /^not ok \d+ - /.test(l) && !/# TODO/.test(l)).length;
  const complete = TAP_KEYS.every((k) => seen[k] === 1);
  return { block, seen, complete, okLines, notOkLines };
};

// Fails closed on skip and todo: a skipped test is an assertion that did not run, and a todo is a test
// nobody wrote. The escape is allow_skipped on the entry, compared exactly, so a second skip is red and
// visible in the diff. A no-show block is always red: a file that imports node:test and registers
// nothing, and a file that calls process.exit(0) before the runner engages, both exit 0 with nothing run.
const judgeTap = ({ status, text, allowSkipped = 0 }) => {
  const t = parseTap(text);
  const problems = [];
  if (!t.complete) {
    problems.push('no TAP summary block (all six of # tests/# pass/# fail/# cancelled/# skipped/# todo at column 0 are required), so nothing was proven');
    return { ok: false, problems, ...t };
  }
  const b = t.block;
  if (status !== 0) problems.push(`exit ${status}`);
  if (b.fail !== 0) problems.push(`# fail ${b.fail}`);
  if (b.cancelled !== 0) problems.push(`# cancelled ${b.cancelled}`);
  if (b.skipped !== Number(allowSkipped || 0)) problems.push(`# skipped ${b.skipped} (allowed ${allowSkipped})`);
  if (b.todo !== 0) problems.push(`# todo ${b.todo}`);
  if (b.tests < 1) problems.push('# tests 0: nothing ran');
  const sum = b.pass + b.fail + b.cancelled + b.todo + b.skipped;
  if (b.tests !== sum) problems.push(`the block does not add up: # tests ${b.tests} != pass+fail+cancelled+todo+skipped (${sum})`);
  if (t.okLines < 1) problems.push('no column-0 "ok N -" line: nothing ran at the top level');
  if (t.notOkLines !== 0) problems.push(`printed ${t.notOkLines} column-0 "not ok" line(s) while the summary says # fail ${b.fail}`);
  return { ok: problems.length === 0, problems, ...t };
};

module.exports = { parseAssertions, parseSummaryAssertions, parseCanonicalSummary, parseGate, judge, parseTap, judgeTap, GATE_SELF, CROSSES, TICKS };
