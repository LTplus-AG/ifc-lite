/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The jobs `Build + WASM + Rust + Node` (test.yml job `test`) gates, as Actions
 * names them: the value `queue_ref.fail_fast_jobs` must have once it is set in
 * `.github/queue-bot.yml`. `test/fail-fast-jobs.test.ts` derives this list from
 * test.yml and requires it here, and requires the committed key to be absent
 * or equal to it. Fail-fast fixtures run with it, whatever the committed
 * policy says.
 */

import type { QueuePolicy } from '../../src/core/policy.js';
import { policy } from '../helpers.js';

export const FAIL_FAST_JOBS: readonly string[] = [
  'Detect changes',
  'Build packages + WASM',
  'Build checks (conformance, ratchets, bundle)',
  'Changed tests observe production',
  'Typecheck',
  'Lint',
  'Node guards',
  'Node scripts tests (shard */2)',
  'Node tests (shard */4)',
  'Provenance tests',
  'Viewer tests (shard *)',
  'Viewer E2E smoke (*/12)',
  'Rust tests',
  'Rust tests (integration files)',
  'Rust tests (retained *)',
  'Rust tests (*)',
  'Rust crate semver',
  'Geometry watertightness census',
  'CSG accept gates (*)',
  'Plato clash-math freshness',
  'Docs checks (docs-only PRs)',
  'Docs site build (mkdocs --strict)',
  'AGENTS.md ratchet',
  'MPL license headers',
  'Silent revert guard',
  'Native instruction counts',
  'Perf ratchet ceilings',
  'Release PR checks',
  'Native adapter (merge-queue batch) / na-native',
  'Native adapter (merge-queue batch) / na-emscripten',
  'Native adapter (merge-queue batch) / na-wasm',
  'Native adapter (merge-queue batch) / na-viewer',
  'Native adapter (merge-queue batch) / na-browser',
  'Native adapter (merge-queue batch) / na-cli-parity',
  'Native adapter (merge-queue batch) / native-adapter',
];

/** The committed policy with fail fast on. */
export function failFastPolicy(patch: (p: QueuePolicy) => void = () => {}): QueuePolicy {
  return policy((p) => {
    p.queueRef.failFastJobs = [...FAIL_FAST_JOBS];
    patch(p);
  });
}
