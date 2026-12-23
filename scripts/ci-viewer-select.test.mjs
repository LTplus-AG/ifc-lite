/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The time estimate of the selected viewer tests (scripts/ci-viewer-select.mjs):
 * a file timed only by the two-at-a-time shards is charged that time, so a
 * selection of such files stays within the budget (#14547).
 *
 * Run: node --test scripts/ci-viewer-select.test.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { computeSelection } from './ci-viewer-select.mjs';

/** A minimal checkout: `src/a.ts` and one test per name that imports it. */
function select(t, { names, manifest, budget }) {
  const root = mkdtempSync(join(tmpdir(), 'viewer-select-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  mkdirSync(join(root, 'packages'));
  put('apps/viewer/package.json', JSON.stringify({ name: 'viewer', scripts: {} }));
  put('apps/viewer/tsconfig.json', '{}');
  put('apps/viewer/test-durations.json', JSON.stringify({ shards: 1, ...manifest }));
  put('apps/viewer/src/a.ts', 'export const a = 1;\n');
  for (const n of names) put(`apps/viewer/src/${n}.test.ts`, "import { a } from './a.js';\nvoid a;\n");
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  return computeSelection({ root, changes: [{ status: 'M', path: 'apps/viewer/src/a.ts' }], budget });
}

test('files with only a concurrent timing count with it, so the selection stays within the budget', (t) => {
  const sel = select(t, {
    names: ['x', 'y', 'z'],
    manifest: { seconds: { 'src/other.test.ts': 1 }, concurrentSeconds: { 'src/x.test.ts': 60, 'src/y.test.ts': 60, 'src/z.test.ts': 60 } },
    budget: 130,
  });
  assert.equal(sel.selected.length, 3);
  assert.equal(sel.ran.length, 2);
  assert.equal(sel.leftOut.length, 1);
  assert.equal(sel.estimatedSeconds, 120);
});

test('a serial timing wins over a concurrent one', (t) => {
  const sel = select(t, {
    names: ['x'],
    manifest: { seconds: { 'src/x.test.ts': 10 }, concurrentSeconds: { 'src/x.test.ts': 14 } },
    budget: 100,
  });
  assert.equal(sel.estimatedSeconds, 10);
});

test('a file without any timing counts with the median of the known ones', (t) => {
  const sel = select(t, {
    names: ['x'],
    manifest: { seconds: { 'src/p.test.ts': 2 }, concurrentSeconds: { 'src/q.test.ts': 6, 'src/r.test.ts': 9 } },
    budget: 100,
  });
  assert.equal(sel.estimatedSeconds, 6);
});
