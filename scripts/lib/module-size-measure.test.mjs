/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { measureTree } from './module-size-measure.mjs';

const SEARCH_DIRS = ['packages', 'apps', 'scripts'];

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'module-size-measure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of SEARCH_DIRS) mkdirSync(join(root, dir), { recursive: true });
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), 'x\n'.repeat(lines));
  }
  return root;
}

const failThrows = (message) => { throw new Error(message); };
const byPath = (files) => Object.fromEntries(files.map((f) => [f.rel, f.lines]));

test('measures every source module under the three roots, and nothing else', (t) => {
  const root = tree(t, {
    'packages/a/src/index.ts': 3,
    'apps/viewer/src/App.tsx': 2,
    'scripts/check-x.mjs': 5,
    'scripts/lib/y.cjs': 1,
    'scripts/notes.md': 9,
    'packages/a/dist/index.ts': 9,
    'packages/a/build/out.mjs': 9,
    'packages/b/pkg/b.d.mts': 9,
    'packages/b/pkg/b.mjs': 9,
    'apps/server/target/gen.ts': 9,
    'apps/web/coverage/lcov.ts': 9,
    'packages/a/node_modules/dep/index.ts': 9,
    'packages/a/.cache/z.ts': 9,
  });
  assert.deepEqual(byPath(measureTree(root, SEARCH_DIRS, failThrows)), {
    'packages/a/src/index.ts': 3,
    'apps/viewer/src/App.tsx': 2,
    'scripts/check-x.mjs': 5,
    'scripts/lib/y.cjs': 1,
  });
});

test('exempt modules are dropped, so the gate and --update share one population', (t) => {
  const root = tree(t, {
    'scripts/check-x.mjs': 2,
    'scripts/check-x.test.mjs': 900,
    'packages/a/src/types.d.ts': 900,
    'packages/a/src/generated/schema.ts': 900,
  });
  assert.deepEqual(byPath(measureTree(root, SEARCH_DIRS, failThrows)), { 'scripts/check-x.mjs': 2 });
});

test('fails closed on a missing search root and on a tree with nothing to measure', (t) => {
  const missing = tree(t, { 'packages/a.ts': 1 });
  rmSync(join(missing, 'apps'), { recursive: true });
  assert.throws(() => measureTree(missing, SEARCH_DIRS, failThrows), /search root .*apps does not exist/);

  const empty = tree(t, { 'scripts/only.test.mjs': 1 });
  assert.throws(() => measureTree(empty, SEARCH_DIRS, failThrows), /no TypeScript or Node-script files matched/);
});
