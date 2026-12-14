/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Unit tests for the check-generated.mjs runner (#13376). One gate is run end
// to end by structural-coverage-followup.test.mjs (#9668).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { allDistBuilt, createGateRunner, printSummary } from './generated-gate-runner.mjs';

function withTree(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'generated-gate-runner-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function pkg(root, name, manifest, ...dirs) {
  const at = join(root, 'packages', name);
  mkdirSync(at, { recursive: true });
  if (manifest !== undefined) writeFileSync(join(at, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  for (const d of dirs) mkdirSync(join(at, d));
}

function quiet(t) {
  const lines = [];
  t.mock.method(console, 'log', (...a) => { lines.push(a.join(' ')); });
  return lines;
}

test('allDistBuilt: false with no packages/ at all', () => {
  withTree((root) => assert.equal(allDistBuilt(root), false));
});

test('allDistBuilt: private packages, non-package dirs and unreadable manifests never block', () => {
  withTree((root) => {
    pkg(root, 'built', { name: 'built' }, 'dist');
    pkg(root, 'internal', { name: 'internal', private: true });
    pkg(root, 'not-a-package', undefined);
    pkg(root, 'broken', '{ not json');
    assert.equal(allDistBuilt(root), true);
  });
});

test('allDistBuilt: a committed pkg/ counts as built, as @ifc-lite/wasm ships', () => {
  withTree((root) => {
    pkg(root, 'wasm', { name: 'wasm' }, 'pkg');
    assert.equal(allDistBuilt(root), true);
  });
});

test('allDistBuilt: one published package without dist/ means not built', () => {
  withTree((root) => {
    pkg(root, 'built', { name: 'built' }, 'dist');
    pkg(root, 'unbuilt', { name: 'unbuilt' });
    assert.equal(allDistBuilt(root), false);
  });
});

test('runGate records a pass, and a failure with its output and fix', (t) => {
  const lines = quiet(t);
  const { results, runGate } = createGateRunner(process.cwd());
  runGate('ok', process.execPath, ['-e', '']);
  runGate('bad', process.execPath, ['-e', 'console.error("drifted"); process.exit(3)'], 'regenerate it');
  assert.deepEqual(results.map((r) => [r.name, r.status]), [['ok', 'pass'], ['bad', 'fail']]);
  assert.match(results[1].detail, /drifted/);
  assert.equal(results[1].fix, 'regenerate it');
  assert.ok(lines.some((l) => l.includes('regenerate it')));
});

test('onlyGate filters runGate but not a recorded skip or info', (t) => {
  quiet(t);
  const { results, record, runGate } = createGateRunner(process.cwd(), 'wanted');
  runGate('other', process.execPath, ['-e', 'process.exit(1)'], 'never');
  runGate('wanted', process.execPath, ['-e', '']);
  record('toolchain', 'info', 'not run', null);
  assert.deepEqual(results.map((r) => [r.name, r.status]), [['wanted', 'pass'], ['toolchain', 'info']]);
});

test('printSummary: true and the fix list on any failure, false otherwise', (t) => {
  const lines = quiet(t);
  const fail = [{ name: 'a', status: 'pass' }, { name: 'b', status: 'fail', fix: 'do b' }, { name: 'c', status: 'skip' }];
  assert.equal(printSummary(fail, false), true);
  for (const count of [/\b1 passed\b/, /\b1 failed\b/, /\b1 skipped\b/, /\b0 informational\b/]) {
    assert.ok(lines.some((l) => count.test(l)), String(count));
  }
  assert.ok(lines.some((l) => l.includes('do b')));
  lines.length = 0;
  assert.equal(printSummary([{ name: 'a', status: 'pass' }, { name: 'i', status: 'info' }], false), false);
  assert.ok(lines.some((l) => l.includes('skipped/informational')));
  lines.length = 0;
  assert.equal(printSummary([{ name: 'a', status: 'pass' }, { name: 'i', status: 'info' }], true), false);
  assert.ok(!lines.some((l) => l.includes('skipped/informational')));
});
