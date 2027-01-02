/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which changed files stop the advisory Node selection, and which packages
 * read a file outside their own source (#14587).
 *
 * Run: node --test scripts/lib/node-select-scope.test.mjs
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

// The changed-test oracle removes newly added production files. Keep this test
// loadable in that state so a missing module fails an assertion, not import.
const scopeModule = await import('./node-select-scope.mjs').catch(() => null);
const need = (name) => (...args) => {
  assert.ok(scopeModule, 'node-select-scope must be available');
  return scopeModule[name](...args);
};
const [classifyPaths, globalDependency, namedPaths, readersOf, withinBudget] =
  ['classifyPaths', 'globalDependency', 'namedPaths', 'readersOf', 'withinBudget'].map(need);

const isGlobal = (path) => globalDependency(['rust/**', 'scripts/build-wasm.sh', 'scripts/*worker-urls.*'])(path);

test('docs, viewer source, scripts, Rust and READMEs do not stop the selection; global inputs and unknown files do', () => {
  const scope = classifyPaths([
    'packages/ids/src/a.ts', 'packages/ids/README.md', '.changeset/a-note.md',
    'docs/guide/ids.md', 'apps/viewer/src/a.tsx', 'scripts/api-surface.json', 'rust/export/tests/fixtures/v.json',
    'scripts/build-wasm.sh', 'scripts/rewrite-worker-urls.mjs', 'rust/export/Cargo.toml', 'packages/ids/package.json', 'new-root-file.txt',
  ], isGlobal);
  assert.deepEqual(scope.outside, ['docs/guide/ids.md', 'apps/viewer/src/a.tsx', 'scripts/api-surface.json', 'rust/export/tests/fixtures/v.json']);
  assert.deepEqual(scope.unmapped, ['scripts/build-wasm.sh', 'scripts/rewrite-worker-urls.mjs', 'rust/export/Cargo.toml', 'packages/ids/package.json', 'new-root-file.txt']);
  assert.deepEqual([...scope.changed], ['packages/ids'], 'a Rust test fixture does not change the WASM');
  assert.deepEqual([...scope.readers], ['packages/ids']);
});

test('Rust source changes the wasm package, but is not package code on its own', () => {
  const scope = classifyPaths(['rust/core/src/lib.rs'], isGlobal);
  assert.deepEqual([...scope.changed], ['packages/wasm']);
  assert.deepEqual(scope.packageDirs, []);
});

function readers(changed, sources, outsideFiles = {}) {
  const lines = Object.entries(sources).flatMap(([file, code]) => code.split('\n').map((text) => ({ file, text })));
  const files = new Set([...Object.keys(sources), ...Object.keys(outsideFiles)]);
  return readersOf({ outside: [changed], named: namedPaths(lines), files, read: (p) => outsideFiles[p] ?? sources[p] }).get(changed);
}

test('a file is read by the package that names it: relative, from the root, by directory, by template', () => {
  assert.deepEqual(readers('docs/architecture/ledger.md', { 'packages/sdk/src/a.test.ts': "new URL('docs/architecture/ledger.md', root)" }), ['packages/sdk']);
  assert.deepEqual(readers('rust/diff/tests/dedup_vectors.json', { 'packages/diff/src/a.test.ts': `new URL(\`../../../rust/diff/tests/\${name}_vectors.json\`, import.meta.url)` }), ['packages/diff']);
  assert.deepEqual(readers('apps/viewer/src/lib/flow/examples/01.json', { 'packages/cli/src/commands/a.test.ts': "resolve(here, '../../../../apps/viewer/src/lib/flow/examples')" }), ['packages/cli']);
  assert.deepEqual(readers('scripts/make.mjs', { 'packages/ifcx/package.json': '  "build": "node ../../scripts/make.mjs --verify && tsc"' }), ['packages/ifcx']);
});

test('a file imported by a named helper counts for the package that names the helper', () => {
  const sources = { 'packages/cli/src/a.test.ts': "import { s } from '../../../apps/viewer/src/test/server.js';" };
  const outside = { 'apps/viewer/src/test/server.ts': "export { s } from './state.js';", 'apps/viewer/src/test/state.ts': '', 'apps/viewer/src/test/other.ts': '' };
  assert.deepEqual(readers('apps/viewer/src/test/state.ts', sources, outside), ['packages/cli']);
  assert.deepEqual(readers('apps/viewer/src/test/other.ts', sources, outside), []);
});

test('a comment, a sibling name and a bare root do not make a reader', () => {
  assert.deepEqual(readers('docs/guide/cli.md', { 'packages/cli/src/a.ts': ' * see `docs/guide/cli.md`\n// docs/guide/cli.md' }), []);
  assert.deepEqual(readers('scripts/lib/ab.mjs', { 'packages/cli/src/a.ts': "import '../../../scripts/lib/a.mjs';" }), []);
  assert.deepEqual(readers('scripts/x.mjs', { 'packages/cli/src/a.ts': "join(root, 'scripts/')" }), []);
});

test('the budget keeps the changed packages, then their direct dependents shortest first, then readers and the rest', () => {
  const plan = (budget, directBudget = budget) => withinBudget({
    affected: ['app', 'big', 'core', 'far', 'reader', 'small'],
    changed: ['core'],
    always: new Set(['core']),
    dependencies: new Map([['big', ['core']], ['small', ['core']], ['app', ['big']], ['far', ['app']], ['core', []], ['reader', []]]),
    seconds: { core: 100, reader: 5, big: 50, small: 10, app: 20 },
    budget,
    directBudget,
  });
  assert.deepEqual(plan(1000), { ran: ['core', 'small', 'big', 'reader', 'app', 'far'], leftOut: [], directLeftOut: [], estimatedSeconds: 205, untimed: ['far'] });
  assert.deepEqual(plan(160).ran, ['core', 'small', 'big'], 'a reader waits for the direct dependents');
  assert.deepEqual(plan(160).directLeftOut, [], 'a reader and transitive dependents left out are not direct');
  assert.deepEqual(plan(140).ran, ['core', 'small', 'reader', 'app'], 'what does not fit is skipped, shorter ones still run');
  assert.deepEqual(plan(140).directLeftOut, ['big']);
  // Two caps on one total: 160 s with the direct dependents, which leaves nothing of 140 s for the rest.
  assert.deepEqual(plan(140, 160), { ran: ['core', 'small', 'big'], leftOut: ['reader', 'app', 'far'], directLeftOut: [], estimatedSeconds: 160, untimed: ['far'] });
  assert.deepEqual(plan(170, 159).directLeftOut, ['big'], 'the direct cap, not the general one, limits direct dependents');
  assert.deepEqual(plan(165, 1000).ran, ['core', 'small', 'big', 'reader'], 'the direct cap does not extend to the rest');
  assert.deepEqual(plan(10), { ran: ['core'], leftOut: ['small', 'big', 'reader', 'app', 'far'], directLeftOut: ['small', 'big'], estimatedSeconds: 100, untimed: ['far'] });
});

test('direct dependents of a changed package come before what only Rust source reaches, and before transitive dependents', () => {
  const plan = withinBudget({
    affected: ['pkg', 'direct', 'transitive', 'wasm', 'rust-only'],
    changed: ['pkg', 'wasm'],
    always: new Set(['pkg']),
    dependencies: new Map([['pkg', []], ['wasm', []], ['direct', ['pkg', 'wasm']], ['transitive', ['direct']], ['rust-only', ['wasm']]]),
    seconds: { pkg: 10, direct: 20, transitive: 300, wasm: 5, 'rust-only': 400 },
    budget: 430,
    directBudget: 430,
  });
  assert.deepEqual(plan.ran, ['pkg', 'direct', 'wasm', 'transitive']);
  assert.deepEqual([plan.leftOut, plan.directLeftOut], [['rust-only'], []]);
});

test('#15995: packages/ifcx plus rust/imported-geometry selects all 12 direct dependents, clash and cli included; past the direct cap the rest are named', () => {
  const scope = classifyPaths(['packages/ifcx/src/imported-graph.ts', 'rust/imported-geometry/src/math.rs'], isGlobal);
  assert.deepEqual([scope.packageDirs, [...scope.changed]], [['packages/ifcx'], ['packages/ifcx', 'packages/wasm']]);
  // Recorded seconds and dependencies on 2026-12-31, frozen: the recorded file changes.
  const seconds = {
    ifcx: 11.2, wasm: 3.9, 'param-runtime': 0.7, 'viewer-embed': 1.6, 'autodesk-service': 2.8, merge: 4.2, collab: 7.3, clash: 12,
    'collab-server': 13.6, parser: 37.6, export: 67.8, create: 152, mcp: 192.1, cli: 219.6,
    sdk: 37.1, geometry: 13.4, diff: 11.5, semantic: 10.4, rhino3dm: 8.6, 'viewer-core': 6.3, renderer: 45, ids: 40.7, 'flow-nodes': 38.5,
  };
  const onIfcx = ['param-runtime', 'viewer-embed', 'autodesk-service', 'merge', 'collab', 'clash', 'collab-server', 'parser', 'export', 'create', 'mcp', 'cli'];
  const onWasm = ['param-runtime', 'viewer-embed', 'clash', 'parser', 'export', 'create', 'mcp', 'cli', 'sdk', 'geometry', 'diff', 'semantic', 'rhino3dm', 'viewer-core'];
  const affected = Object.keys(seconds);
  const plan = (directBudget) => withinBudget({
    affected,
    changed: ['ifcx', 'wasm'],
    always: new Set(['ifcx']),
    dependencies: new Map(affected.map((name) => [name, [
      ...(onIfcx.includes(name) ? ['ifcx'] : []), ...(onWasm.includes(name) ? ['wasm'] : []),
      ...(['renderer', 'ids', 'flow-nodes'].includes(name) ? ['parser'] : []),
    ]])),
    seconds,
    budget: 600,
    directBudget,
  });
  const fits = plan(1050);
  assert.equal(onIfcx.length, 12);
  assert.deepEqual(fits.ran, ['ifcx', ...onIfcx]);
  assert.deepEqual(fits.directLeftOut, []);
  assert.equal(fits.estimatedSeconds, 723);
  assert.deepEqual([...fits.leftOut].sort(), affected.filter((name) => !fits.ran.includes(name)).sort(), 'past 600 s nothing else is added');
  assert.deepEqual(plan(700).directLeftOut, ['cli']);
  assert.ok(plan(600).ran.includes('clash'), 'even at 600 s clash runs, because the shortest go first');
});

test('reader distances distinguish direct readers from transitive readers reached through intermediate imports', () => {
  const sources = {
    'packages/cli/vitest.config.ts': "import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';",
    'packages/mid/src/a.test.ts': "import { buildNodeTestArgs } from '../../../scripts/lib/node-test-workers.mjs';",
    'packages/ifcx/package.json': '  "test": "node ../../scripts/run-node-test.mjs tsx --test src/*.test.ts"',
    'packages/both/package.json': '  "test": "node ../../scripts/run-node-test.mjs tsx --test src/*.test.ts"',
    'packages/both/vitest.config.ts': "import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';",
  };
  const outsideFiles = {
    'scripts/run-node-test.mjs': "import { buildNodeTestArgs } from './lib/node-test-workers.mjs';",
    'scripts/lib/node-test-workers.mjs': "import { cgroupCpuLimit } from './vitest-workers.mjs';",
    'scripts/lib/vitest-workers.mjs': 'export function cgroupCpuLimit() { return undefined; }',
  };
  const lines = Object.entries(sources).flatMap(([file, code]) => code.split('\n').map((text) => ({ file, text })));
  const files = new Set([...Object.keys(sources), ...Object.keys(outsideFiles)]);
  const input = {
    outside: ['scripts/lib/vitest-workers.mjs'],
    named: namedPaths(lines),
    files,
    read: (p) => outsideFiles[p] ?? sources[p],
  };

  assert.deepEqual(
    readersOf(input).get('scripts/lib/vitest-workers.mjs'),
    ['packages/both', 'packages/cli', 'packages/ifcx', 'packages/mid'],
    'readersOf keeps returning all affected reader dirs sorted',
  );

  assert.equal(typeof scopeModule?.readerDistancesOf, 'function', 'readerDistancesOf must preserve reader hop distances');
  const distances = scopeModule.readerDistancesOf(input).get('scripts/lib/vitest-workers.mjs');
  assert.deepEqual(
    [...distances.entries()],
    [['packages/both', 1], ['packages/cli', 1], ['packages/ifcx', 3], ['packages/mid', 2]],
  );

  assert.equal(typeof scopeModule?.executionTiers, 'function', 'executionTiers must partition ran packages into priority tiers');
  const tiers = scopeModule.executionTiers({
    ran: ['sdk', 'direct-dep', 'both', 'cli', 'mid', 'trans-dep', 'ifcx'],
    always: new Set(['sdk']),
    dependencies: new Map([['sdk', []], ['direct-dep', ['sdk']], ['trans-dep', ['direct-dep']]]),
    readerDistances: new Map([['both', 1], ['cli', 1], ['mid', 2], ['ifcx', 3]]),
  });
  assert.deepEqual(tiers, [
    { name: 'changed', packages: ['sdk'] },
    { name: 'direct', packages: ['direct-dep', 'both', 'cli'] },
    { name: 'transitive', packages: ['mid', 'trans-dep', 'ifcx'] },
  ]);
});

test('withinBudget prioritizes direct readers ahead of transitive readers and keeps all readers on the non-direct budget', () => {
  const plan = (budget, directBudget = budget) => withinBudget({
    affected: ['core', 'direct-dep', 'trans-dep', 'direct-reader', 'mid-reader', 'far-reader'],
    changed: ['core'],
    always: new Set(['core']),
    dependencies: new Map([
      ['core', []],
      ['direct-dep', ['core']],
      ['trans-dep', ['direct-dep']],
      ['direct-reader', []],
      ['mid-reader', []],
      ['far-reader', []],
    ]),
    readerDistances: new Map([['direct-reader', 1], ['mid-reader', 2], ['far-reader', 3]]),
    seconds: { core: 100, 'direct-dep': 50, 'trans-dep': 20, 'direct-reader': 10, 'mid-reader': 30, 'far-reader': 40 },
    budget,
    directBudget,
  });

  assert.deepEqual(
    plan(1000).ran,
    ['core', 'direct-dep', 'direct-reader', 'mid-reader', 'trans-dep', 'far-reader'],
    'direct reader precedes transitive readers even when transitive readers have larger suites',
  );
  assert.deepEqual(
    plan(185),
    {
      ran: ['core', 'direct-dep', 'direct-reader', 'trans-dep'],
      leftOut: ['mid-reader', 'far-reader'],
      directLeftOut: [],
      estimatedSeconds: 180,
      untimed: [],
    },
  );
  assert.deepEqual(
    plan(155, 1000),
    {
      ran: ['core', 'direct-dep'],
      leftOut: ['direct-reader', 'mid-reader', 'trans-dep', 'far-reader'],
      directLeftOut: [],
      estimatedSeconds: 150,
      untimed: [],
    },
    'the direct dependent cap does not extend to readers',
  );
});
