// The module graph of `server/` has no cycles.
//
// `server/db.js` takes a snapshot before a pending migration, and the backup command needs the open
// application database, so each imported the other: `db.js` -> `backup.js` -> `db.js`. Neither import
// was needed by the code that was actually being called. The fix moved the two functions into
// `server/backup-lib.js`, which imports nothing from the app, so both sides import down instead of
// across.
//
// A comment saying "do not import db.js here" is not a guard: it does not fail, it does not run, and
// the next person adding a helper to the CLI has no reason to read it. This test reads the real import
// statements - static and dynamic, which is how the cycle was written in the first place - and fails
// with the path of any cycle it finds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SERVER = new URL('../server/', import.meta.url);

// Every specifier a module can pull in: `import x from './a.js'`, `import './a.js'`, `import('./a.js')`.
// A dynamic import is included on purpose: the cycle this guards against was written with `await
// import()`, which a static-only reader would call a clean graph.
export function specifiersOf(source) {
  const out = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])(\.[^'"]+)\1/g;
  for (const m of source.matchAll(re)) out.push(m[2]);
  return out;
}

export function importGraph(dir = SERVER) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
  const graph = {};
  for (const file of files) {
    const source = fs.readFileSync(new URL(file, dir), 'utf8');
    graph[file] = specifiersOf(source)
      .map((spec) => path.posix.normalize(spec.replace(/^\.\//, '')))
      .map((spec) => (spec.endsWith('.js') ? spec : `${spec}.js`))
      .filter((spec) => files.includes(spec));
  }
  return graph;
}

export function findCycles(graph) {
  const cycles = [];
  const seen = new Set();
  const walk = (node, stack) => {
    if (stack.includes(node)) {
      const loop = stack.slice(stack.indexOf(node));
      const key = [...loop].sort().join('|');
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push([...loop, node]);
      }
      return;
    }
    for (const next of graph[node] || []) walk(next, [...stack, node]);
  };
  for (const node of Object.keys(graph)) walk(node, []);
  return cycles;
}

test('the reader sees the real edges, including the dynamic ones', () => {
  const graph = importGraph();
  // If the parsing above ever stops matching, every assertion below would pass on an empty graph. These
  // are the edges that exist today, one static and one dynamic.
  assert.ok(graph['db.js'].includes('migrations.js'), `db.js -> migrations.js not read: ${JSON.stringify(graph['db.js'])}`);
  assert.ok(graph['db.js'].includes('backup-lib.js'), 'db.js -> backup-lib.js not read');
  assert.ok(graph['backup.js'].includes('db.js'), 'the dynamic import of db.js from the command line was not read, so this test cannot see the cycle it guards');
  assert.ok(graph['backup.js'].includes('backup-lib.js'));
  assert.deepEqual(specifiersOf("const m = await import('./x.js');"), ['./x.js']);
  assert.deepEqual(specifiersOf("import a from './y.js';"), ['./y.js']);
  assert.deepEqual(specifiersOf("import './z.js';"), ['./z.js']);
  assert.deepEqual(specifiersOf("import fs from 'node:fs';"), []);
  assert.deepEqual(specifiersOf("const m = require('./z.js');"), ['./z.js'], 'a require() edge was not read');
});

test('no module in server/ imports its way back to itself', () => {
  const cycles = findCycles(importGraph());
  assert.deepEqual(cycles, [], `import cycle(s): ${cycles.map((c) => c.join(' -> ')).join(' ; ')}`);
});

test('the migration snapshot does not go through the command-line module', () => {
  // The specific edge that was removed, named so a re-introduction is unambiguous in the failure.
  const db = fs.readFileSync(new URL('db.js', SERVER), 'utf8');
  assert.doesNotMatch(db, /import\(\s*['"]\.\/backup\.js['"]\s*\)/, 'db.js imports backup.js again: the cycle is back');
  assert.match(db, /import\(\s*['"]\.\/backup-lib\.js['"]\s*\)/);
  // And the library itself must stay free of the app, or the break is cosmetic.
  const lib = fs.readFileSync(new URL('backup-lib.js', SERVER), 'utf8');
  assert.deepEqual(specifiersOf(lib), [], 'backup-lib.js must import nothing local');
});
