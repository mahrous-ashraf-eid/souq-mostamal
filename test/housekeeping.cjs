// Old sessions and one-off search terms are purged by the daily housekeeping (first run forced to 1.5 s). Throwaway DB, port 4983.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-hk-')), dbf = path.join(dir, 's.db'); let pass = 0, fail = 0; const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const start = (env) => spawn('node', ['--no-warnings', 'server/index.js'], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PORT: '4983', SOUQ_DB: dbf, ...env }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let p = start({}); await sleep(3500); p.kill(); await sleep(500);
  let d = new DatabaseSync(dbf); const uid = d.prepare('SELECT id FROM users LIMIT 1').get().id;
  d.prepare("INSERT INTO sessions(token,user_id,created_at) VALUES ('a'||substr(hex(randomblob(32)),2),?,datetime('now','-40 days'))").run(uid);
  d.prepare("INSERT INTO sessions(token,user_id,created_at) VALUES ('b'||substr(hex(randomblob(32)),2),?,datetime('now','-1 days'))").run(uid);
  d.prepare("INSERT INTO search_terms(q,count,last_at) VALUES ('old one',1,datetime('now','-40 days')),('old popular',9,datetime('now','-40 days')),('fresh',1,datetime('now'))").run(); d.close();
  p = start({ SOUQ_HOUSEKEEP_FIRST_MS: '1500' }); await sleep(4500); p.kill(); await sleep(500);
  d = new DatabaseSync(dbf, { readOnly: true });
  ok('old session gone, recent kept', d.prepare("SELECT count(*) c FROM sessions WHERE token LIKE 'a%'").get().c === 0 && d.prepare("SELECT count(*) c FROM sessions WHERE token LIKE 'b%'").get().c === 1);
  const q = d.prepare('SELECT q FROM search_terms').all().map((r) => r.q);
  ok('old one-off term gone', !q.includes('old one')); ok('popular and fresh terms kept', q.includes('old popular') && q.includes('fresh'));
// The gate reads a number, not a pile of lines: a script that cannot state how many assertions it ran
// is unknown, not green. `node test/with-server.cjs` fails a script that ends without this line.
console.log(`SUMMARY passed=${pass} failed=${fail}`);
  d.close(); fs.rmSync(dir, { recursive: true, force: true }); console.log(pass + ' pass ' + fail + ' fail'); process.exit(fail ? 1 : 0);
})();
