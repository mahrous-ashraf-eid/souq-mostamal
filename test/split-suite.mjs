// Split the suite into batches, from test/suite.json - never by hand.
//
// Why: the batch lists used to be written by hand. When the suite grew from 68 to 73, two scripts
// (mobile-refresh, fts-tokenizer-conversion) silently fell out of every batch and the "full gate" ran
// 71 of 73 without saying so. A hand-kept list of what to run is a list that goes stale the moment the
// suite changes, and the failure mode is a green number that covers less than it claims.
//
// The split is deterministic: paths sorted, then dealt round-robin across the batches. Same suite in,
// same batches out, on any machine.
//
//   node test/split-suite.mjs 6          one batch per line, space-separated paths
//   node test/split-suite.mjs 6 --json   { batches: [[path...], ...] }
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Paths the gate must run: every required entry, sorted. Quarantine entries run too but never block. */
export function runnablePaths(suite) {
  return suite.scripts
    .filter((s) => s.tier === 'required' || s.tier === 'quarantine')
    .map((s) => s.path)
    .sort();
}

/**
 * Deal the paths into `n` batches. Round-robin keeps the batches close in size when the suite changes
 * and needs no duration data; the point is that no path can be left out, not that the times are equal.
 */
export function splitSuite(suite, n) {
  const paths = runnablePaths(suite);
  const batches = Array.from({ length: Math.max(1, n) }, () => []);
  paths.forEach((p, i) => batches[i % batches.length].push(p));
  return batches.filter((b) => b.length);
}

if (process.argv[1] && process.argv[1].endsWith('split-suite.mjs')) {
  const n = Number(process.argv[2]) || 6;
  const suite = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/suite.json'), 'utf8'));
  const batches = splitSuite(suite, n);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ batches }, null, 1));
  else for (const b of batches) console.log(b.join(' '));
}
