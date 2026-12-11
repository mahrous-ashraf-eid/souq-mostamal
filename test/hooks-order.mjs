// React rule of hooks, enforced statically: a hook must never sit below an early return in the
// same function.
//
// Why this exists: on 10 Dec 2026 both web screens that matter most, /post and /chat, rendered a
// completely blank page for every signed-in user. `#root` had zero children and React threw error
// #310 ("rendered more hooks than during the previous render"), because a `useRef` used as a
// double-submit guard had been added *below* `if (user === undefined) return <Spinner />`. The
// first render returned early, the second one ran the extra hook, and React unmounted the tree.
//
// Nobody saw it for hours: the app looked fine to a visitor (both screens redirect to login), the
// screenshots in the repo predated the change, and the only automated signal was a UI sweep that
// was not wired into the suite. A render test needs Chrome, so this file is the part that can run
// everywhere: it reads the source, finds the pattern, and fails the suite.
//
// It is deliberately conservative — it only reports a hook that appears after a top-level
// `if (...) return` inside the same function body, which is the exact shape that broke /post and
// /chat. A false positive here costs one comment; a false negative costs a blank page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : (fail++, console.log('FAIL', n, x)); };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['web/src', 'mobile/rn/app', 'mobile/rn/src'];

const HOOK = /^\s+(?:const\s*\[|const\s+\w+\s*=\s*use[A-Z]|use[A-Z]\w*\()/;
const EARLY_RETURN = /^  if\s*\(.*\)\s*(?:return|\{\s*return)/;
const FUNCTION_START = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[\w$]+\s*\(|^(?:export\s+)?const\s+[\w$]+\s*=\s*(?:\([^)]*\)|\w+)\s*=>|^(?:export\s+)?(?:async\s+)?\([^)]*\)\s*=>/;

// The detector itself, so a broken regex cannot make this file pass forever.
function scan(source) {
  const lines = source.split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (FUNCTION_START.test(l)) starts.push(i); });
  const hits = [];
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s], to = s + 1 < starts.length ? starts[s + 1] : lines.length;
    let early = -1;
    for (let i = from; i < to; i++) if (EARLY_RETURN.test(lines[i])) { early = i; break; }
    if (early < 0) continue;
    for (let i = early + 1; i < to; i++) {
      if (HOOK.test(lines[i])) hits.push({ line: i + 1, hook: lines[i].trim().slice(0, 80), earlyReturnLine: early + 1 });
    }
  }
  return { hits, functions: starts.length };
}

// 1. the detector still detects the bug it was written for
const broken = [
  'export default function Screen() {',
  '  const [user] = useState(null);',
  '  if (!user) return null;',
  '  const guard = useRef(false);',
  '  return <div/>;',
  '}',
].join('\n');
ok('detector flags a hook below an early return', scan(broken).hits.length === 1, JSON.stringify(scan(broken).hits));
ok('detector flags nothing when the hook comes first', scan([
  'export default function Screen() {',
  '  const guard = useRef(false);',
  '  const [user] = useState(null);',
  '  if (!user) return null;',
  '  return <div/>;',
  '}',
].join('\n')).hits.length === 0);

// 2. the real trees
let scanned = 0, withHooks = 0;
const problems = [];
for (const rel of targets) {
  const dir = path.join(root, rel);
  if (!fs.existsSync(dir)) continue;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!/node_modules|dist|\.expo|\.git/.test(p)) stack.push(p); continue; }
      if (!/\.(jsx?|tsx?|mjs)$/.test(e.name)) continue;
      const src = fs.readFileSync(p, 'utf8');
      if (!/use[A-Z]/.test(src)) continue;
      scanned++; withHooks++;
      const { hits } = scan(src);
      for (const h of hits) problems.push(`${path.relative(root, p)}:${h.line} hook «${h.hook}» after the early return at line ${h.earlyReturnLine}`);
    }
  }
}
ok('found the app sources to scan', scanned > 15, `scanned ${scanned}`);
ok('no hook sits below an early return', problems.length === 0, '\n  ' + problems.join('\n  '));

console.log(`\nscanned ${scanned} files with hooks in ${targets.join(', ')}`);
console.log(`\n${pass} passed, ${fail} failed`);
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
