/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TerrainGrid } from './terrain-mesh.js';

/** How large a part is, as the sources word it. */
export const shareOf = (part: number, whole: number) => part / whole < 0.01 ? 'Less than 1 %' : `${Math.round(100 * part / whole)} %`;
export const countMissing = (values: Float32Array) => values.reduce((count, value) => count + Number(!Number.isFinite(value)), 0);

/** East, south, south-east and south-west: with their opposites, the eight directions of a grid. */
const DIRECTIONS = [[1, 0], [0, 1], [1, 1], [-1, 1]] as const;
const NONE = 0xffff;

/**
 * Closes gaps by interpolating between ground on both sides, in up to four directions, the shorter
 * ones weighing more. A sample is only filled where such a line is at most `maxGap` metres long, so
 * nothing is extrapolated and every filled height lies between heights of the source.
 */
export function interpolateTerrainGaps(grid: TerrainGrid, maxGap: number): Float32Array {
  const { values, width, height, resolution } = grid;
  const sums = new Float64Array(values.length);
  const weights = new Float64Array(values.length);
  const steps = [new Uint16Array(values.length), new Uint16Array(values.length)];
  const ground = [new Float32Array(values.length), new Float32Array(values.length)];
  /** Distance to, and height of, the next sample with ground, seen from `at` towards `from`. */
  const look = (side: 0 | 1, at: number, from: number, inside: boolean) => {
    const known = Number.isFinite(values[at]);
    steps[side][at] = known ? 0 : inside && steps[side][from] !== NONE ? steps[side][from] + 1 : NONE;
    ground[side][at] = known ? values[at] : inside ? ground[side][from] : NaN;
  };
  for (const [dx, dy] of DIRECTIONS) {
    const next = dy * width + dx;
    const length = Math.hypot(dx, dy) * resolution;
    for (let i = 0; i < values.length; i++) {
      const col = i % width - dx, row = Math.floor(i / width) - dy;
      look(0, i, i - next, col >= 0 && col < width && row >= 0);
    }
    for (let i = values.length - 1; i >= 0; i--) {
      const col = i % width + dx, row = Math.floor(i / width) + dy;
      look(1, i, i + next, col >= 0 && col < width && row < height);
      const before = steps[0][i], after = steps[1][i];
      if (!before || before === NONE || after === NONE) continue;
      const gap = (before + after) * length;
      if (gap > maxGap) continue;
      sums[i] += (ground[0][i] * after + ground[1][i] * before) / (before + after) / gap;
      weights[i] += 1 / gap;
    }
  }
  return values.map((value, i) => weights[i] ? sums[i] / weights[i] : value);
}
