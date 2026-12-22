/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the selected viewer tests run (scripts/ci-viewer-select.mjs): a file
 * timed only by the two-at-a-time shards is charged that time, so a selection
 * of such files stays within the budget (#14547), and the quick repo-wide
 * checks run whatever the budget (#14586).
 *
 * Run: node --test scripts/ci-viewer-select.test.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { computeSelection } from './ci-viewer-select.mjs';

/** A minimal checkout: `src/a.ts` and one test per name that imports it. */
function select(t, { names, manifest, budget, always = [], changed = 'apps/viewer/src/a.ts', unreached = [] }) {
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
  for (const n of unreached) put(`apps/viewer/src/${n}.test.ts`, 'export {};\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  return computeSelection({ root, changes: [{ status: 'M', path: changed }], budget, always });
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

const CHECK = 'apps/viewer/src/check.test.ts';
const checked = {
  names: ['x', 'y'], unreached: ['check'], always: [CHECK],
  manifest: { seconds: { 'src/x.test.ts': 50, 'src/y.test.ts': 50, 'src/check.test.ts': 5 } },
};

test('an always-run check runs first, whatever the budget, and counts towards it', (t) => {
  const cut = select(t, { ...checked, budget: 60 });
  assert.equal(cut.ran[0], CHECK);
  assert.equal(cut.ran.length, 2);
  assert.equal(cut.leftOut.length, 1);
  assert.equal(cut.estimatedSeconds, 55);
  assert.deepEqual(cut.always, [CHECK], 'the saved record names it');
  assert.deepEqual(select(t, { ...checked, budget: 0 }).ran, [CHECK]);
});

test('an always-run check that the change also reaches runs once', (t) => {
  const sel = select(t, { ...checked, always: ['apps/viewer/src/x.test.ts'], budget: 100 });
  assert.deepEqual(sel.ran, ['apps/viewer/src/x.test.ts', 'apps/viewer/src/y.test.ts']);
});

test('the checks run unless the change is known not to affect them', (t) => {
  const ran = (changed) => select(t, { ...checked, changed, budget: 100 }).ran;
  for (const unknown of [
    'apps/viewer/index.html', 'pnpm-lock.yaml', 'turbo.json', 'package.json', 'packages/cli/package.json',
    'packages/cli/data/a.json', 'packages/cli/generated/a.ts', 'new-directory/a.txt', 'new-root-file.txt',
  ]) assert.deepEqual(ran(unknown), [CHECK], unknown);
  for (const harmless of [
    'packages/cli/src/a.ts', '.changeset/a.md', 'docs/a.md', 'rust/core/src/lib.rs', 'scripts/a.mjs', 'apps/server/src/a.rs',
  ]) assert.deepEqual(ran(harmless), [], harmless);
});

test('an always-run check that no longer exists is an error, not a silent gap', (t) => {
  assert.throws(() => select(t, { ...checked, always: ['apps/viewer/src/gone.test.ts'], budget: 100 }), /gone\.test\.ts/);
});

test('the REAL list runs with no budget left, and every check on it is fast', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const sel = computeSelection({ root, changes: [{ status: 'M', path: 'apps/viewer/index.html' }], budget: 0 });
  for (const known of ['i18n/german-glossary', 'store/teardown-registry']) {
    assert.equal(sel.ran.filter((p) => p === `apps/viewer/src/${known}.test.ts`).length, 1, known);
  }
  const { seconds, concurrentSeconds } = JSON.parse(readFileSync(join(root, 'apps/viewer/test-durations.json'), 'utf8'));
  for (const path of sel.ran) {
    const file = path.slice('apps/viewer/'.length);
    const time = seconds[file] ?? concurrentSeconds[file];
    // The limit scripts/lib/viewer-select-always.mjs states.
    assert.ok(time <= 10, `${file} takes ${time} s: too slow to run on every viewer PR`);
  }
});
