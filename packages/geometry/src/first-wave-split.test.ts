/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { splitFastFirstWave } from './first-wave-split.js';

describe('splitFastFirstWave', () => {
  it('returns null when chunk fits within waveSize', () => {
    const jobs = new Uint32Array([1, 0, 10, 2, 10, 20]);
    expect(splitFastFirstWave(jobs, null, new Set(), 4)).toBeNull();
  });

  it('picks non-void jobs first while preserving every job and aligned affinity', () => {
    // 6 jobs: ids 10, 20, 30, 40, 50, 60 where 10 and 30 are void hosts
    const jobs = new Uint32Array([
      10, 0, 10,
      20, 10, 20,
      30, 20, 30,
      40, 30, 40,
      50, 40, 50,
      60, 50, 60,
    ]);
    const affinity = new Uint32Array([100, 200, 300, 400, 500, 600]);
    const split = splitFastFirstWave(jobs, affinity, new Set([10, 30]), 3);
    expect(split).not.toBeNull();
    // Picked: 20, 40, 50 (all non-void)
    expect(Array.from(split!.waveJobs)).toEqual([20, 10, 20, 40, 30, 40, 50, 40, 50]);
    // Remaining: 10, 30, 60 with matching affinity keys
    expect(Array.from(split!.restJobs)).toEqual([10, 0, 10, 30, 20, 30, 60, 50, 60]);
    expect(Array.from(split!.restAffinity!)).toEqual([100, 300, 600]);
  });

  it('tops up with void hosts if fewer than waveSize void-free jobs exist', () => {
    const jobs = new Uint32Array([
      1, 0, 5,
      2, 5, 10,
      3, 10, 15,
      4, 15, 20,
    ]);
    const split = splitFastFirstWave(jobs, null, new Set([1, 2, 4]), 2);
    expect(split).not.toBeNull();
    // Job 3 (void-free) first, then job 1 (top-up)
    expect(Array.from(split!.waveJobs)).toEqual([3, 10, 15, 1, 0, 5]);
    expect(Array.from(split!.restJobs)).toEqual([2, 5, 10, 4, 15, 20]);
    expect(split!.restAffinity).toBeNull();
  });
});
