// Run the whole suite N times and say whether it is stable.
//
// A suite that fails one script in twenty is worse than a smaller suite: "all green" stops meaning
// anything. This runs the real `test:all` command over and over and reports every run, so a flake
// shows up as a number instead of a surprise.
//
//   node test/stability.mjs            (10 runs)
//   RUNS=3 node test/stability.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const runs = Number(process.env.RUNS || 10);
const cmd = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['test:all'];
const [bin, ...args] = cmd.split(' ');

const results = [];
for (let i = 1; i <= runs; i++) {
  const started = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  const secs = Math.round((Date.now() - started) / 1000);
  const output = (r.stdout || '') + (r.stderr || '');
  // the harness prints its own summary; older versions printed "FAILED: script, script"
  const rawFailed = (output.match(/^failures: (.+)$/m) || [])[1] || (output.match(/^FAILED: (.+)$/m) || [])[1] || null;
  const failed = rawFailed && rawFailed !== 'none' ? rawFailed : null;
  const timedOut = (output.match(/^timed out: (.+)$/m) || [])[1] || null;
  if (r.status !== 0) fs.writeFileSync(`/tmp/stability-run-${i}.log`, output);
  const passed = (output.match(/ALL SCRIPTS PASSED \((\d+)\)/) || [])[1] || null;
  results.push({ run: i, ok: r.status === 0, secs, passed, failed, timedOut });
  console.log(`run ${i}/${runs}: ${r.status === 0 ? 'green' : 'RED'} (${secs}s)` + (failed ? ` — ${failed}` : '') + (timedOut && timedOut !== 'none' ? ` [timed out: ${timedOut}]` : ''));
}
const red = results.filter((r) => !r.ok);
console.log('\n' + '-'.repeat(60));
console.log(`runs: ${runs}, green: ${runs - red.length}, red: ${red.length}`);
for (const r of red) console.log(`  run ${r.run}: ${r.failed || 'no failure line'} (full output: /tmp/stability-run-${r.run}.log)`);
const slowest = results.reduce((a, b) => (b.secs > a.secs ? b : a), results[0]);
console.log(`slowest run: ${slowest.secs}s (run ${slowest.run})`);
if (red.length) { console.log('\nUNSTABLE'); process.exit(1); }
console.log(`\nSTABLE: ${runs}/${runs} green`);
