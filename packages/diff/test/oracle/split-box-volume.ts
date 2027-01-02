/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SplitCandidate } from './split-merge-claim.js';
import { boxIntersection, boxVolume } from './split-merge-geometry.js';
import type { EntityAabb } from './types.js';

/** Mirror of rust/diff/src/split_box_volume.rs for the comparison vectors. */
export function volumesFit(pieces: readonly SplitCandidate<unknown>[], tolerance: number): boolean {
  const factor = 1 + tolerance + 64 * Number.EPSILON;
  let total = 0;
  let capacity = 0;
  let overlapping = false;
  for (const [i, p] of pieces.entries()) {
    const volume = p.fingerprint.volume!;
    const size = boxVolume(p.aabb);
    if (volume > size * factor) return false;
    for (let j = 0; j < i; j++) {
      const b = pieces[j];
      const shared = boxIntersection(p.aabb, b.aabb);
      overlapping ||= shared > 0;
      const pair = size + boxVolume(b.aabb) - shared;
      if (volume + b.fingerprint.volume! > pair * factor) return false;
    }
    capacity += size;
    total += volume;
  }
  if (pieces.length === 2) return true;
  if (overlapping) capacity = unionVolume(pieces.map((p) => p.aabb));
  return total <= capacity * factor;
}

function unionVolume(boxes: EntityAabb[]): number {
  const edges = (axis: number) =>
    [...new Set(boxes.flatMap((b) => [b.min[axis], b.max[axis]]))].sort((a, b) => a - b);
  const xs = edges(0);
  const zs = edges(2);
  const events = boxes.flatMap((b) => {
    const lo = zs.indexOf(b.min[2]);
    const hi = zs.indexOf(b.max[2]);
    return [{ y: b.min[1], b, lo, hi, delta: 1 }, { y: b.max[1], b, lo, hi, delta: -1 }];
  }).sort((a, b) => a.y - b.y);
  const counts = new Int32Array(zs.length);
  let volume = 0;
  for (let x = 1; x < xs.length; x++) {
    let area = 0;
    let length = 0;
    let last = events[0].y;
    for (const { y, b, lo, hi, delta } of events) {
      if (b.min[0] > xs[x - 1] || b.max[0] < xs[x] || b.min[1] >= b.max[1]) continue;
      area += (y - last) * length;
      last = y;
      for (let i = lo; i < hi; i++) {
        counts[i] += delta;
        if (counts[i] === 0 || (counts[i] === 1 && delta === 1)) length += delta * (zs[i + 1] - zs[i]);
      }
    }
    volume += (xs[x] - xs[x - 1]) * area;
  }
  return volume;
}
