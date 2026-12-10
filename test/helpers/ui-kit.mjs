// Shared plumbing for the two browser checks in the suite (ui-sweep, ui-recovery).
//
// Three things the suite needs from a check, and both scripts used to get wrong:
//   1. an output folder that exists. The screenshots are the evidence a person looks at, and the
//      old scripts assumed someone had made /tmp/qa/souq first, so a fresh machine failed with ENOENT.
//   2. assertion lines the report can read back ("PASS <name>" / "FAIL <name> -- <detail>"), so a
//      run of 400 screens still shows up as a number next to every other script.
//   3. a non-zero exit when anything failed. Before this file both scripts printed their problems
//      and exited 0, which is a check that can never fail the build.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The counter moved into test/helpers/assert.cjs on 10 Dec. This file used to count on its own, which
// meant the harness had to trust the number it typed; now the same call that decides an assertion
// produces the count, and the harness compares it against the lines it parsed.
const gate = createRequire(import.meta.url)('./assert.cjs');

// Required, never a fallback. A UI file that defaults to 3700 drives whatever answers there, and its
// assertions then describe someone else's server. The harness sets BASE to the one it booted.
export const BASE = process.env.BASE;
if (!BASE) { console.error('a ui test needs BASE (the server under test). Run it through test/with-server.cjs.'); process.exit(2); }
export const OUT = process.env.OUT || '/tmp/qa/souq';
export const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

export const ensureOut = () => { fs.mkdirSync(OUT, { recursive: true }); return OUT; };
export const shotPath = (name) => path.join(OUT, name);

// One assertion line, in the format test/with-server.cjs parses. Returns ok so a caller can count.
// The detail keeps the " -- " prefix the journey logs have always used; assert.cjs only prints it when
// the assertion failed, so a passing line reads the same as before.
export function check(name, ok, detail = '') {
  return gate.assertion(name, ok, ok ? '' : ' -- ' + String(detail).replace(/\s+/g, ' ').slice(0, 200));
}

// Ends the run with the status the suite reads. Called once, after the browser is closed.
export function exitOnFailure(failed) {
  // The gate reads a number, not a pile of lines: a script that cannot say how many checks it ran is
  // unknown, not green. The summary comes from the shared counters now, and the ##GATE## line is
  // emitted by the same module's exit hook.
  gate.report();
  if (failed || gate.state.failed) process.exit(1);
}
