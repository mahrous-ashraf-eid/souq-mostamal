// Weird page/query numbers must never give a 500. Spawns its own server on :3792 with a temporary data dir.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'souq-page-'));
const p = spawn('node', ['--no-warnings', 'server/index.js'], { env: { ...process.env, PORT: '3792', SOUQ_DATA_DIR: dir, SOUQ_DB: path.join(dir, 't.db') }, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 4000));
let fail = 0, pass = 0;
for (const q of ['page=1e308', 'page=99999999999999999999', 'page=-5', 'page=abc', 'page=2.7', 'seller=abc', 'category_id=1e999', 'q=%00']) {
  const r = await fetch('http://127.0.0.1:3792/api/listings?' + q); (r.status < 500 ? pass++ : (fail++, console.log('FAIL', q, r.status)));
}
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
p.kill(); fs.rmSync(dir, { recursive: true, force: true }); console.log(pass + ' pass ' + fail + ' fail'); process.exit(fail ? 1 : 0);
