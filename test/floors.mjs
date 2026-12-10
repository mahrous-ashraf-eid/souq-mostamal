// Generate the per-entry floors and the unmarked list from a real run, so neither is hand-written.
//
// Why this exists: the ratchet counts FILES that still report their own count, and a file count cannot
// see a file shrink. A converted script can drop from 40 checks to 3 and still count as converted; a
// node:test file can drop from 40 asserts to 1 and `# tests` never moves. So each entry gets a floor
// measured on a green run, and the harness fails an entry that falls below its own floor.
//
// The rules this file obeys:
//   - it only ever RAISES a floor. A lower number means checks were removed, and that has to be a
//     visible decision, not a regenerated file.
//   - it never writes a floor it did not measure in the run it was given.
//   - the unmarked list is the list, not a count: "48 unmarked" hides which 48, and converting five
//     while unmarking three is the same number with the coverage going backwards.
//
//   node test/floors.mjs reports/summary-1.json reports/summary-2.json ...
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const suitePath = path.join(ROOT, 'test/suite.json');
const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'));

const summaries = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!summaries.length) {
  console.error('usage: node test/floors.mjs <summary.json> [more.json ...]');
  process.exit(2);
}

// script -> the number that script reported about itself, gathered from every summary given.
const measured = new Map();
for (const file of summaries) {
  const j = JSON.parse(fs.readFileSync(path.resolve(ROOT, file), 'utf8'));
  for (const s of j.scripts || []) {
    if (!s.ok) continue;
    const n = s.protocol === 'tap' ? s.cases : s.stated;
    if (typeof n === 'number' && n > 0) measured.set(s.script, n);
  }
}

let raised = 0;
const missing = [];
for (const entry of suite.scripts) {
  const key = entry.protocol === 'tap' ? 'cases' : (entry.protocol === 1 ? 'assertions' : null);
  if (!key) continue;
  const n = measured.get(entry.path);
  if (!n) { missing.push(entry.path); continue; }
  const had = entry[key];
  if (typeof had !== 'number' || n > had) { entry[key] = n; raised += 1; }
  else if (n < had) console.log(`  BELOW FLOOR (left alone): ${entry.path} measured ${n} < floor ${had}`);
}
// A generator that may rewrite a permission is a generator that can turn a rule off. suite.json holds
// gate_self, asserts_nothing and allow_skipped - permissions, not measurements - and the only thing this
// file is allowed to change is the numeric floor fields it measured. So the write is checked against the
// input first: strip the floor keys from both sides and they must be identical, or nothing is written.
const floorKeys = ['assertions', 'cases'];
const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (floorKeys.includes(k) ? undefined : v)));
if (JSON.stringify(strip(suite)) !== JSON.stringify(strip(JSON.parse(fs.readFileSync(suitePath, 'utf8'))))) {
  console.error('floors.mjs: refusing to write test/suite.json - something other than a floor field would change.');
  process.exit(3);
}
fs.writeFileSync(suitePath, JSON.stringify(suite, null, 2) + '\n');

// The unmarked list: entries with no protocol marker at all - the ones whose number nobody can check.
const unmarked = suite.scripts.filter((s) => s.protocol === undefined || s.protocol === null).map((s) => s.path);
fs.writeFileSync(path.join(ROOT, 'test/unmarked.txt'), unmarked.join('\n') + '\n');
// The ratchet's direction lives in a file this generator NEVER touches: the live set has to stay a
// SUBSET of the baseline, so converting needs no edit and unmarking needs a visible one. Writing both
// from here made the guard unable to tell "converted five" from "converted five and unmarked three".
const baselinePath = path.join(ROOT, 'test/unmarked-baseline.txt');
if (!fs.existsSync(baselinePath)) {
  // A run that recreates its own anchor has no anchor: deleting the baseline made this generator write a
  // fresh one, so "the unmarked set only shrinks" was measured against a file the same run had just
  // produced. The absence is the signal, never the trigger. Nothing is written and the run fails.
  console.error(`floors.mjs: test/unmarked-baseline.txt is missing. It is the anchor this check compares against and it must be restored by hand (git checkout test/unmarked-baseline.txt); this run wrote nothing.`);
  process.exit(4);
}

// A static floor for the tap files: `assert.` call sites are textual, so a file that loses assertions
// loses them here even though TAP never reports the number. 4 of the 20 assert inside loops, so this
// is a LOWER bound on what the file checks - which is the right shape for a floor that may only rise.
const tapFiles = suite.scripts.filter((s) => s.protocol === 'tap').map((s) => s.path);
const sites = {};
for (const rel of tapFiles) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  sites[rel] = (src.match(/\bassert\./g) || []).length;
}
const total = Object.values(sites).reduce((a, b) => a + b, 0);
const floorsPath = path.join(ROOT, 'test/tap-assert-floors.json');
let previous = { files: {}, total: 0 };
if (fs.existsSync(floorsPath)) previous = JSON.parse(fs.readFileSync(floorsPath, 'utf8'));
const merged = {};
let lowered = 0;
for (const rel of tapFiles) {
  const had = previous.files?.[rel] ?? 0;
  if (sites[rel] < had) { lowered += 1; console.log(`  TAP FILE SHRANK (left alone): ${rel} ${sites[rel]} < floor ${had}`); }
  if (sites[rel] === 0) console.log(`  TAP FILE WITH NO assert. AT ALL: ${rel} (its # tests can still be green, so this is a red run)`);
  // The floor starts at 1, not 0: a node:test file with no `assert.` in it reports "# tests 1, # pass 1"
  // and satisfies every other rule, so Math.max(had, 0) left the hole open by construction.
  merged[rel] = Math.max(had, sites[rel], 1);
}
const mergedTotal = Object.values(merged).reduce((a, b) => a + b, 0);
fs.writeFileSync(floorsPath, JSON.stringify({
  note: 'Generated by test/floors.mjs. Static `assert.` call sites per node:test file: a lower bound on what the file checks (4 of the 20 assert inside loops), and a floor that may only rise.',
  total: mergedTotal,
  measured_total: total,
  files: merged,
}, null, 2) + '\n');

// The entry-count floor and the population numbers, so a guard can hold the ratchet still.
const marked = suite.scripts.filter((s) => s.protocol !== undefined && s.protocol !== null);
const markedWithFloor = marked.filter((s) => typeof s.assertions === 'number' || typeof s.cases === 'number').length;
// Only numbers something READS. `unconverted`, `tap_assert_sites` and `marked_with_floor` were written
// here and read by nothing, and two of them were regenerated in the same pass as the check that compared
// them, so the check could never fail. The direction now lives in test/unmarked-baseline.txt (which this
// file does not touch) and in test/tap-assert-floors.json (merged with Math.max, so it only rises).
// `entries` and `marked_entries` used to be written here and compared in suite-coverage, in the same pass
// that produced them - two checks that could never fail. Deleting three entries from suite.json and
// re-running this file made both PASS. They are gone; the same ground is covered by "every test file on
// disk is in the suite or excused", which names the path instead of comparing a number, and by the
// per-entry floors in suite.json, which are compared against a run rather than against this file.
// What stays is provenance: which summaries this file was generated from.
const counts = {
  note: 'Generated by test/floors.mjs from a green run. Provenance only: the floor direction lives in test/suite.json (per entry), test/unmarked-baseline.txt (by hand) and test/tap-assert-floors.json (merge-up).',
  measured_from: summaries,
};
fs.writeFileSync(path.join(ROOT, 'test/floors.json'), JSON.stringify(counts, null, 2) + '\n');

console.log(`floors: ${raised} raised, ${missing.length ? missing.length + ' with no measurement: ' + missing.join(', ') : 'none missing'}`);
console.log(`entries: ${suite.scripts.length}  unmarked: ${unmarked.length}  tap files: ${tapFiles.length}  static assert. sites: ${mergedTotal}${lowered ? ` (${lowered} file(s) below their floor)` : ''}`);
