/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15207: Vitest must not start more workers than a nested cgroup limit allows. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cgroupCpuLimit, cgroupWorkerLimit } from './vitest-workers.mjs';

/** A cgroup tree on disk: `files` maps a group path to its cpu.max text, or null for an unreadable one. */
function tree(t, group, files) {
  const dir = mkdtempSync(join(tmpdir(), 'cgroup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'fs');
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path, 'cpu.max');
    mkdirSync(text === null ? file : join(root, path), { recursive: true });
    if (text !== null) writeFileSync(file, text);
  }
  const self = join(dir, 'self');
  writeFileSync(self, `0::${group}\n`);
  return { root, self };
}

test('a job limit inside a larger group limit decides the workers', (t) => {
  const paths = tree(t, '/host/builds/job', {
    'host/builds/job': '400000 100000\n', 'host/builds': '1600000 100000\n', host: 'max 100000\n',
  });
  assert.equal(cgroupCpuLimit(paths), 4);
  assert.deepEqual(cgroupWorkerLimit({ available: 12, ...paths }), { maxWorkers: 3 });
});

test('a smaller limit on an outer group decides the workers', (t) => {
  const paths = tree(t, '/outer/job', { 'outer/job': '800000 100000\n', outer: '200000 100000\n' });
  assert.deepEqual(cgroupWorkerLimit({ available: 12, ...paths }), { maxWorkers: 1 });
});

test('part of a CPU still gets one worker', (t) => {
  const paths = tree(t, '/job', { job: '50000 100000\n' });
  assert.deepEqual(cgroupWorkerLimit({ available: 12, ...paths }), { maxWorkers: 1 });
});

test('Vitest keeps its default when Node already reports the limit', (t) => {
  const paths = tree(t, '/job', { job: '400000 100000\n' });
  assert.deepEqual(cgroupWorkerLimit({ available: 4, ...paths }), {});
});

test('Vitest keeps its default without a limit', (t) => {
  const paths = tree(t, '/job', { job: 'max 100000\n' });
  assert.equal(cgroupCpuLimit(paths), undefined);
  assert.deepEqual(cgroupWorkerLimit({ available: 12, ...paths }), {});
});

test('Vitest keeps its default without cgroups, as on macOS and Windows', () => {
  const missing = join(tmpdir(), 'no-cgroups-here');
  assert.deepEqual(cgroupWorkerLimit({ available: 12, root: missing, self: join(missing, 'self') }), {});
});

test('an unreadable or malformed limit file is skipped and outer limits still count', (t) => {
  const unreadable = tree(t, '/outer/job', { 'outer/job': null, outer: '600000 100000\n' });
  assert.equal(cgroupCpuLimit(unreadable), 6);
  const alone = tree(t, '/job', { job: null });
  assert.deepEqual(cgroupWorkerLimit({ available: 12, ...alone }), {});
  for (const text of ['broken\n', '', '400000\n', '400000 0\n', '400000 100000garbage\n']) {
    const malformed = tree(t, '/job', { job: text });
    assert.deepEqual(cgroupWorkerLimit({ available: 12, ...malformed }), {}, JSON.stringify(text));
  }
});
