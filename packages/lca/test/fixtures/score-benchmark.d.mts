/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LcaDataset, Matcher } from '../../src/index.js';

export interface BenchmarkCase {
  query: string;
  ifcType: string;
  accept: string[];
}

export function scoreBenchmark(
  matcher: Matcher,
  dataset: LcaDataset,
  cases: readonly BenchmarkCase[],
  concurrency?: number,
): Promise<{ top1: number; top3: number; n: number; misses: string[] }>;

export function accepted(code: string, accept: readonly string[]): boolean;
