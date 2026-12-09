/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type FirstBatchWaitSource = 'geometry-pool' | 'fast-path-claim' | 'not-applicable' | null;
export function legacySource(metrics: { firstBatchWaitMs?: unknown } | null | undefined): FirstBatchWaitSource;
export function firstBatchSource(result: {
  firstBatchWaitSource?: FirstBatchWaitSource;
  metrics?: { firstBatchWaitMs?: unknown };
} | null | undefined): FirstBatchWaitSource;
export function firstBatchComparable(currentSource: FirstBatchWaitSource, baselineSource: FirstBatchWaitSource): boolean;
