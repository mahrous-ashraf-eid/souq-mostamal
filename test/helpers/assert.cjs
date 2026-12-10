// The count a script reports about itself, emitted by the assertion helper instead of typed by hand.
//
// The defect this closes: a script writes its own summary, so any failure format nobody has thought of
// yet passes behind "SUMMARY passed=1 failed=0" and exit 0. Widening the pattern list buys today's
// formats only. Here the number comes from the same call that decided each assertion, and the harness
// compares it against the lines it parsed - red in BOTH directions.
//
// What this does NOT do: it does not remove trust in the script's own code. A failure marker printed by
// hand in a shape nobody knows about stays invisible to both sides. Converting a script makes the
// counted path the easy path; it cannot make the uncounted one impossible.
//
// Written with fs.writeSync(1, ...) rather than console.log: stdout to a pipe is asynchronous in Node,
// and the exit hook is the last moment anything can be written.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const state = { asserted: 0, failed: 0, done: false };

// The nonce is a freshness marker, not a forgery defence: it proves the line came from a run of this
// script under this harness invocation (a stale log or a copied line fails), and it proves nothing
// about whether the script that printed it is honest. Say that plainly rather than implying more.
const nonce = String(process.env.SOUQ_GATE_NONCE || '');

function assertion(name, cond, extra = '') {
  state.asserted += 1;
  const good = !!cond;
  if (!good) state.failed += 1;
  process.stdout.write(`${good ? 'PASS' : 'FAIL'} ${name}${good || extra === '' ? '' : ' ' + extra}\n`);
  return good;
}

const summary = () => `SUMMARY passed=${state.asserted - state.failed} failed=${state.failed}`;
// prints the line every script in this suite already ends with, from the same counters
const report = () => { const s = summary(); process.stdout.write(s + '\n'); return s; };

function emit() {
  if (state.done) return;
  state.done = true;
  const script = path.relative(ROOT, process.argv[1] || '');
  const line = JSON.stringify({ v: 1, script, nonce, asserted: state.asserted, failed: state.failed });
  try { fs.writeSync(1, `##GATE## ${line}\n`); } catch { }
}

process.on('exit', emit);

module.exports = { assertion, summary, report, emit, state };
