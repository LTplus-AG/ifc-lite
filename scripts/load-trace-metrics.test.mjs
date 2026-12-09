/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const tsxCli = process.env.TSX_CLI ?? fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));
const traceTest = fileURLToPath(new URL('../tests/benchmark/load-trace-metrics.test.ts', import.meta.url));

test('PR #13126: node test suite runs load trace metric branch coverage', () => {
  // A nested runner inherits NODE_TEST_CONTEXT and then reports to this parent over a
  // binary channel instead of stdout, so drop it and ask for the spec reporter.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [tsxCli, '--test', '--test-reporter=spec', traceTest], { encoding: 'utf8', env });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /first batch wait uses the normal pool epoch/);
  assert.match(result.stdout, /first batch wait uses claim to first received batch/);
});
