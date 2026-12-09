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

const ROOT = path.resolve(import.meta.dirname, '..');
let pass = 0;
const failures = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { failures.push(`${name}${detail ? ' - ' + detail : ''}`); console.log(`FAIL ${name}${detail ? ' ' + detail : ''}`); }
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

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) { console.error('\n' + failures.join('\n')); process.exit(1); }
