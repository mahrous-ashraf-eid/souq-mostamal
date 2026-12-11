// A port the operating system says is free, instead of a random number in a fixed range.
//
// The random-range habit (36000 + random(2000)) was the cause of the flaky suite: two scripts could
// land on the same number, or land on a port a previous script's server had not released yet, and the
// test then talked to somebody else's server or to nothing at all ("connect ECONNREFUSED").
import net from 'node:net';

export const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

// Spawn a server on a free port and wait until it answers. If the port turns out to be taken between
// the check and the bind, try again on another one instead of failing the script.
export async function spawnServerOnce({ spawn, script = 'server/index.js', env, cwd }) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const port = await freePort();
    const child = spawn(process.execPath, [script], { cwd, env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) break;
      try { const r = await fetch(`${base}/api/meta`); if (r.ok) return { child, port, base }; } catch { }
      await new Promise((r) => setTimeout(r, 250));
    }
    try { child.kill('SIGTERM'); } catch { }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('could not start a test server on a free port');
}
