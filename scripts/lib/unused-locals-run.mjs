/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { ts7Executable, TS7_CHECKER_ARGS, ts7Env } from '../tsc7.mjs';

export function runUnusedLocals(project, cwd) {
  // Run native TypeScript 7 directly with the same --checkers 2 + GOMEMLIMIT
  // budget as scripts/tsc7.mjs, avoiding TS6's 6-10 GiB Node heap and the
  // per-package Node wrapper overhead across all 89 workspace packages.
  return spawnSync(ts7Executable(), [
    ...TS7_CHECKER_ARGS,
    '--noEmit', '--noUnusedLocals', '--pretty', 'false', '-p', project,
  ], {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: { ...ts7Env(process.env), FORCE_COLOR: '0', NO_COLOR: '1' },
  });
}

export function tscRunDetails(run) {
  return `TypeScript status=${run.status}, signal=${run.signal}, error=${run.error?.message ?? 'none'}\nstdout:\n${run.stdout ?? ''}\nstderr:\n${run.stderr ?? ''}`;
}

// tsc completes with 0 (clean), 1 (diagnostics, emit skipped) or 2
// (diagnostics, outputs generated). Classification still rejects non-diagnostics.
// Reject signals, truncated output and non-compiler exit statuses before counting.
export function assertCompleteTscRun(run) {
  assert.ok(!run.error && !run.signal && [0, 1, 2].includes(run.status),
    `TypeScript must run to completion\n${tscRunDetails(run)}`);
}
