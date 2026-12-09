// The app's token refresh is a security-relevant path, so it is not a manual command: this runs the
// app package's own test from the server suite. The app project lives at mobile/rn in this repo
// (or wherever SOUQ_APP_DIR points); when it is missing this fails loudly instead of skipping.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// the app now lives inside this repo; SOUQ_APP_DIR still overrides for a checkout that keeps it elsewhere
const APP_DIR = process.env.SOUQ_APP_DIR
  || [path.resolve(ROOT, 'mobile', 'rn'), path.resolve(ROOT, '..', 'souq-app')]
    .find((d) => fs.existsSync(path.join(d, 'tests', 'refresh.test.mjs')))
  || path.resolve(ROOT, 'mobile', 'rn');
const script = path.join(APP_DIR, 'tests', 'refresh.test.mjs');

if (!fs.existsSync(script)) {
  console.log(`FAIL the app project is not at ${APP_DIR} (set SOUQ_APP_DIR to the Expo project folder)`);
  process.exit(1);
}

const r = spawnSync(process.execPath, [script], {
  cwd: APP_DIR,
  env: { ...process.env, SOUQ_SERVER_DIR: ROOT },
  stdio: 'inherit',
});
process.exit(r.status === 0 ? 0 : 1);
