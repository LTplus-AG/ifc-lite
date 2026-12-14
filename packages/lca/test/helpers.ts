/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { parseDataset, type LcaDataset } from '../src/index.js';

/** Parse a JSON file relative to this test directory. */
export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
}

/** Raw synthetic document: KBOB-shaped names and codes, invented factors. */
export function syntheticJson(): Record<string, unknown> {
  return readJson('./fixtures/synthetic-kbob.json') as Record<string, unknown>;
}

export function synthetic(): LcaDataset {
  return parseDataset(syntheticJson());
}

export function material(dataset: LcaDataset, code: string) {
  const m = dataset.materials.find((x) => x.code === code);
  if (!m) throw new Error(`fixture has no ${code}`);
  return m;
}

/** The linear-time budget, as in @ifc-lite/timing-ladder: a quadratic slip still costs seconds. */
export const BUDGET_MS = 500;

/**
 * CPU milliseconds `run` takes, the least of three runs. The wall clock also
 * counts the time a loaded runner did not schedule us, which failed
 * merge-queue batches at 217 ms; CPU time measures the work, and the minimum
 * drops one-off GC and JIT cost (see @ifc-lite/timing-ladder for the
 * measurements). The counter is process-wide, so this needs Vitest's
 * default `forks` pool, one test file per process; a `threads` pool would
 * share the counter, and refuses here.
 */
export async function cpuMs(run: () => unknown): Promise<number> {
  if (!isMainThread) throw new Error('cpuMs reads process-wide CPU time; run lca tests in the forks pool');
  let least = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = process.cpuUsage();
    await run();
    const { user, system } = process.cpuUsage(start);
    least = Math.min(least, (user + system) / 1000);
  }
  return least;
}
