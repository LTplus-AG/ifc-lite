/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * scripts/lib/test-file-reporter.mjs through a real node:test run: the file
 * list counts every file whose run completed, and the `durations` format
 * (test.yml's viewer shards) records whole-file elapsed seconds.
 *
 * Run: node --test scripts/lib/test-file-reporter.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TSX = join(HERE, '../../node_modules/.bin/tsx');
const FILE_REPORTER = join(HERE, 'test-file-reporter.mjs');
const TMP = mkdtempSync(join(tmpdir(), 'test-file-reporter-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

/** Run node:test over scratch files with the file reporter; return what it wrote, parsed. */
function reporterRun(name, files, format = '') {
  const root = join(TMP, name);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  const out = join(root, 'files.json');
  const { NODE_TEST_CONTEXT: _ignored, ...env } = process.env;
  const entries = Object.keys(files).filter((f) => /\.test\.tsx?$/.test(f)).sort(); // @source-text-assertion-ok picks test entrypoints from the fixture's own file names
  // A non-zero status is expected (one fixture crashes on import); a spawn error is not.
  const r = spawnSync(TSX, ['--test', '--test-concurrency=2', ...entries], {
    cwd: root,
    timeout: 60_000,
    env: { ...env, TEST_FILE_REPORT_FORMAT: format, NODE_OPTIONS: `--test-reporter=tap --test-reporter-destination=/dev/null --test-reporter=${FILE_REPORTER} --test-reporter-destination=${out}` },
  });
  assert.ifError(r.error);
  return { root: realpathSync(root), data: JSON.parse(readFileSync(out, 'utf8')) };
}

test('the file list counts every file whose run completed: passing, crashing on import, only skipped, or with its tests declared in a helper', () => {
  const { root, data } = reporterRun('reported', {
    'src/a.test.ts': "import test from 'node:test';\ntest('a', () => {});\ntest.describe('g', () => { test('n', () => {}); });\n",
    'src/b.test.ts': "import './missing-module.js';\n",
    'src/d/c.test.tsx': "import test from 'node:test';\ntest.skip('s', () => {});\n",
    // The shape of apps/viewer's i18n catalogue tests: `test()` is called in a helper.
    'src/e.test.ts': "import { contract } from './helpers/contract.ts';\ncontract();\n",
    'src/helpers/contract.ts': "import test from 'node:test';\nexport function contract() { test('h', () => {}); }\n",
  });
  const files = data.map((f) => relative(root, f).split('\\').join('/')).sort();
  assert.deepEqual(files, ['src/a.test.ts', 'src/b.test.ts', 'src/d/c.test.tsx', 'src/e.test.ts']);
});

test('the duration format records whole-file elapsed seconds under concurrent execution', () => {
  const { data: timings } = reporterRun('timings', {
    'src/wait.test.ts': "import test from 'node:test'; test('wait', () => new Promise((r) => setTimeout(r, 100)));",
    'src/fast.test.ts': "import test from 'node:test'; test('fast', () => {});",
  }, 'durations');
  assert.deepEqual(Object.keys(timings), ['src/fast.test.ts', 'src/wait.test.ts']);
  assert.ok(timings['src/fast.test.ts'] > 0);
  assert.ok(timings['src/wait.test.ts'] >= 0.1, 'the file duration includes the test body');
});
