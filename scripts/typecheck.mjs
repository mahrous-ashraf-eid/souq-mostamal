// Type gate: TypeScript reads the plain JS with --checkJs. No rewrite, no build step, no emit.
// It runs against the server entry point, which is where the request-handling code lives.
//
// Why this exists: it found 16 real type errors on the first run, including a query parameter used
// as an array (server/index.js:983 -> a 500 on a crafted request) and a Date passed where a number
// was expected. Anything it reports is a bug the tests did not catch.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const local = 'node_modules/.bin/tsc';
const cmd = existsSync(local) ? local : 'npx';
const args = existsSync(local) ? [] : ['-y', '-p', 'typescript', 'tsc'];
const run = spawnSync(cmd, [...args,
  '--allowJs', '--checkJs', '--noEmit', '--skipLibCheck',
  '--noImplicitAny', 'false', '--strict', 'false',
  '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
  'server/index.js'], { stdio: 'inherit', shell: process.platform === 'win32' });
if (run.status !== 0) {
  console.error('\ntypecheck: TypeScript reported errors above. Fix them; do not widen the flags.');
  process.exit(run.status || 1);
}
console.log('typecheck: 0 errors');
