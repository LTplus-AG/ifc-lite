/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Concurrency cap for Node's built-in test runner (`node --test` / `tsx --test`)
 * under nested cgroup v2 CPU limits (#15207).
 *
 * `node --test` defaults to `os.availableParallelism() - 1` concurrent test
 * files. Linux applies the smallest `cpu.max` on the path from the process's
 * cgroup to the root, but libuv 1.51 to 1.53 returns the outermost one
 * (https://github.com/libuv/libuv/pull/5377). Nested limits therefore cause
 * `node --test` and `tsx --test` to start more concurrent test files than the
 * job may run.
 *
 * Reuses `cgroupCpuLimit` from `./vitest-workers.mjs` and inserts
 * `--test-concurrency=<N>` only when Node overstates the effective CPU limit
 * and the caller did not already pass `--test-concurrency`. On macOS, Windows,
 * unthrottled hosts, or single-level limits Node already sees, args pass
 * through unchanged.
 *
 * TODO(remove-by: every Node version in package.json#engines bundles that libuv fix, louistrue)
 */
import { availableParallelism } from 'node:os';
import { cgroupCpuLimit } from './vitest-workers.mjs';

/** True when `args` already specifies `--test-concurrency` before any `--` separator. */
export function hasExplicitTestConcurrency(args) {
  for (const arg of args) {
    if (arg === '--') break;
    if (arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')) return true;
  }
  return false;
}

/**
 * Concurrent file limit for `node --test` when Node overstates available CPUs,
 * or `undefined` when Node's own default should stand.
 */
export function nodeTestConcurrency({ available = availableParallelism(), ...paths } = {}) {
  const limit = cgroupCpuLimit(paths);
  return limit !== undefined && limit < available ? Math.max(1, limit - 1) : undefined;
}

/**
 * Return `args` with `--test-concurrency=<N>` inserted immediately after `--test`
 * when a tighter nested cgroup v2 limit applies and no explicit
 * `--test-concurrency` was supplied. Otherwise return a shallow copy of `args`.
 */
export function buildNodeTestArgs(args, options = {}) {
  if (hasExplicitTestConcurrency(args)) return [...args];
  const separator = args.indexOf('--');
  const optionEnd = separator === -1 ? args.length : separator;
  const testIndex = args.indexOf('--test');
  if (testIndex === -1 || testIndex >= optionEnd) return [...args];
  const concurrency = nodeTestConcurrency(options);
  if (concurrency === undefined) return [...args];
  return [
    ...args.slice(0, testIndex + 1),
    `--test-concurrency=${concurrency}`,
    ...args.slice(testIndex + 1),
  ];
}
