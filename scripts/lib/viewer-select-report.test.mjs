/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { decideStatus } from '../ci-viewer-select-status.mjs';
import { runSelectedTests } from './viewer-select-run.mjs';

// #15256: drive the runner and the final status from the same recorded outcome.
// Stand in for GNU timeout so the test never waits for a real job deadline.
const partial = 'TAP version 13\nok 1 - src/a.test.ts\n';
const complete = (failed) => partial + (failed ? 'not ok' : 'ok') + ' 2 - src/b.test.ts\n'
  + `1..2\n# tests 2\n# pass ${failed ? 1 : 2}\n# fail ${failed ? 1 : 0}\n# cancelled 0\n# duration_ms 20\n`;

for (const [scenario, code, tap, expected] of [
  ['progress before timeout', 124, partial, /timed out/],
  ['progress before forced kill', 137, partial, /timed out/],
  ['no time to start', 124, null, /not started/],
  ['completed with a failure', 1, complete(true), /failed/],
  ['completed green rerun', 0, complete(false), /2 selected viewer test file\(s\) passed/],
]) {
  test(`selected viewer report and queue status agree on ${scenario} (#15256)`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'selected-report-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'files.txt'), 'src/a.test.ts\nsrc/b.test.ts\n');
    writeFileSync(join(dir, 'timeout'), `#!/bin/sh
printf '%s' "$TAP" > "\${NODE_OPTIONS##*=}"
exit "$CODE"
`, { mode: 0o755 });
    const summary = join(dir, 'summary');
    const log = t.mock.method(console, 'log', () => {});
    const env = {
      PATH: dir, CODE: String(code), TAP: tap ?? '', CI_SHARD_RETRY: 'on',
      GITHUB_STEP_SUMMARY: summary, JOB_TIMEOUT_MINUTES: '20',
      JOB_STARTED_AT: String(tap === null ? 1 : Math.floor(Date.now() / 1000)),
    };
    runSelectedTests({ root: dir, viewer: '.', dir, env, runner: ['tsx'] });
    const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
    assert.equal(existsSync(join(dir, 'attempt1.tap')), tap !== null);
    assert.equal(result.exitCode, code);
    if (code === 1) assert.deepEqual(result.failedFiles, ['src/b.test.ts']);
    const status = decideStatus({
      phase: 'final', mode: 'on', repo: 'owner/repo', headRepo: 'owner/repo',
      jobStatus: 'success', selectOutcome: 'success', run: 'true', runOutcome: 'success', result,
    });
    assert.equal(status.state, code === 0 ? 'success' : 'failure');
    const warnings = log.mock.calls.map(({ arguments: [line] }) => line)
      .filter((line) => line.startsWith('::warning title=Selected viewer tests::'));
    assert.equal(warnings.length, code === 0 ? 0 : 1);
    for (const text of [readFileSync(summary, 'utf8'), ...warnings]) {
      assert.match(text, expected);
      if (code === 124 || code === 137) {
        assert.doesNotMatch(text, /failed|file\(s\) ran/);
        assert.match(text, /re-run all jobs or push/i);
      }
    }
  });
}
