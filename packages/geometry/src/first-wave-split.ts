/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Splits a small, fast initial wave off the first geometry jobs chunk so
 * worker[0] flushes visible geometry in milliseconds instead of waiting for
 * an entire 256-512 job adaptive slice (which often includes dozens of CSG
 * opening cuts) to finish before the first `batch` message is posted.
 *
 * Every input job is preserved verbatim across `waveJobs` and `restJobs` so
 * total element count and output geometry identity are unchanged.
 */

export const FIRST_WAVE_FAST_JOBS = 12;

export interface FirstWaveSplit {
  waveJobs: Uint32Array;
  restJobs: Uint32Array;
  restAffinity: Uint32Array | null;
}

/**
 * Partition `jobs` (flat `[id, start, end]` triples) into a small first wave
 * preferring void-free elements (avoiding CSG opening cuts in Batch #1) and
 * the remaining jobs + aligned affinity keys. Returns `null` when the chunk is
 * already small enough (`totalJobs <= waveSize`).
 */
export function splitFastFirstWave(
  jobs: Uint32Array,
  affinity: Uint32Array | null,
  voidHostIds: ReadonlySet<number>,
  waveSize = FIRST_WAVE_FAST_JOBS,
): FirstWaveSplit | null {
  const totalJobs = Math.floor(jobs.length / 3);
  if (waveSize <= 0 || totalJobs <= waveSize) return null;

  const hasAffinity = affinity !== null && affinity.length === totalJobs;
  const chosen = new Uint8Array(totalJobs);
  const pickedIndices: number[] = [];

  // Prefer elements without void openings (fast extrusions/slabs/columns) so
  // Batch #1 never blocks behind multi-opening boolean CSG.
  for (let i = 0; i < totalJobs && pickedIndices.length < waveSize; i++) {
    if (!voidHostIds.has(jobs[i * 3])) {
      chosen[i] = 1;
      pickedIndices.push(i);
    }
  }
  // If fewer than `waveSize` void-free elements exist, top up in order.
  for (let i = 0; i < totalJobs && pickedIndices.length < waveSize; i++) {
    if (!chosen[i]) {
      chosen[i] = 1;
      pickedIndices.push(i);
    }
  }

  const waveCount = pickedIndices.length;
  const restCount = totalJobs - waveCount;
  const waveJobs = new Uint32Array(waveCount * 3);
  for (let k = 0; k < waveCount; k++) {
    const src = pickedIndices[k] * 3;
    const dst = k * 3;
    waveJobs[dst] = jobs[src];
    waveJobs[dst + 1] = jobs[src + 1];
    waveJobs[dst + 2] = jobs[src + 2];
  }

  const restJobs = new Uint32Array(restCount * 3);
  const restAffinity = hasAffinity ? new Uint32Array(restCount) : null;
  for (let i = 0, r = 0; i < totalJobs; i++) {
    if (chosen[i]) continue;
    const src = i * 3;
    const dst = r * 3;
    restJobs[dst] = jobs[src];
    restJobs[dst + 1] = jobs[src + 1];
    restJobs[dst + 2] = jobs[src + 2];
    if (restAffinity && affinity) restAffinity[r] = affinity[i];
    r++;
  }

  return { waveJobs, restJobs, restAffinity };
}
