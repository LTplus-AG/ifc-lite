/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/refresh-viewer-test-durations.mjs');

/** A checkout holding empty viewer test files and the given timing table. */
function checkout(t, files, manifest) {
  const root = mkdtempSync(join(tmpdir(), 'viewer-timing-coverage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of new Set(files.map((f) => dirname(join(root, 'apps/viewer', f))))) mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(root, 'apps/viewer', f), '');
  writeFileSync(join(root, 'apps/viewer/test-durations.json'), JSON.stringify(manifest));
  return root;
}

const names = (n, prefix = 'src/a/t') => Array.from({ length: n }, (_, i) => `${prefix}${i}.test.ts`);
const timings = (files) => Object.fromEntries(files.map((f) => [f, 1]));

function check(t, files, concurrentSeconds) {
  const root = checkout(t, files, { shards: 20, seconds: {}, concurrentSeconds });
  return spawnSync(process.execPath, [SCRIPT, '--check-coverage', root], { encoding: 'utf8' });
}

test('the daily check passes at 90% and fails one file below it, with the refresh command', (t) => {
  const files = names(1010);
  const enough = check(t, files, timings(files.slice(0, 909)));
  assert.equal(enough.status, 0, enough.stdout + enough.stderr);
  const short = check(t, files, timings(files.slice(0, 908)));
  assert.equal(short.status, 1, short.stdout + short.stderr);
  // @source-text-assertion-ok subject is the spawned CLI's stdout, not a source file
  assert.match(short.stdout, /^908\/1010 [^]*--concurrent-run/);
});

test('timings of deleted files do not count as coverage', (t) => {
  const r = check(t, names(1000), timings([...names(800), ...names(1000, 'src/gone/t')]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^800\/1000 /); // @source-text-assertion-ok subject is the spawned CLI's stdout, not a source file
});

test('a truncated viewer tree is an error, not full coverage', (t) => {
  const files = names(999);
  const r = check(t, files, timings(files));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /found 999 viewer test files/); // @source-text-assertion-ok subject is the spawned CLI's stderr, not a source file
});

test('the shard suite every batch runs stays green when 200 viewer test files have no timing', (t) => {
  const src = readdirSync(join(ROOT, 'apps/viewer/src'), { recursive: true })
    .map((p) => `src/${p.split('\\').join('/')}`).filter((p) => /\.test\.tsx?$/.test(p));
  const manifest = JSON.parse(readFileSync(join(ROOT, 'apps/viewer/test-durations.json'), 'utf8'));
  const root = checkout(t, [...src, ...names(200, 'src/unmeasured/t')], manifest);
  // The real suite and everything it reads, over the real tree plus the new files.
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  for (const p of [
    'scripts/lib', 'scripts/viewer-test-shards.mjs', 'scripts/viewer-test-shards.test.mjs',
    'apps/viewer/package.json', '.github/workflows/test.yml',
  ]) cpSync(join(ROOT, p), join(root, p), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'));
  // Without these a nested runner reports to this one and always exits 0.
  const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(root, 'scripts/viewer-test-shards.test.mjs')], { cwd: root, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok \d+ - the real test files form an exact partition/m); // @source-text-assertion-ok subject is the spawned suite's TAP output, not a source file
});
