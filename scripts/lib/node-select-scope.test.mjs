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

test('the budget keeps the changed packages, then takes the nearest dependents, longest suite first', () => {
  const plan = (budget) => withinBudget({
    affected: ['app', 'big', 'core', 'far', 'reader', 'small'],
    changed: ['core'],
    always: new Set(['core']),
    dependencies: new Map([['big', ['core']], ['small', ['core']], ['app', ['big']], ['far', ['app']], ['core', []], ['reader', []]]),
    seconds: { core: 100, reader: 5, big: 50, small: 10, app: 20 },
    budget,
  });
  assert.deepEqual(plan(1000), { ran: ['core', 'reader', 'big', 'small', 'app', 'far'], leftOut: [], estimatedSeconds: 205, untimed: ['far'] });
  assert.deepEqual(plan(155).ran, ['core', 'reader', 'big']);
  assert.deepEqual(plan(140).ran, ['core', 'reader', 'small', 'app'], 'what does not fit is skipped, shorter ones still run');
  assert.deepEqual(plan(10), { ran: ['core'], leftOut: ['reader', 'big', 'small', 'app', 'far'], estimatedSeconds: 100, untimed: ['far'] });
});
