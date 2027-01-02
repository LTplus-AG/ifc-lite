/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from './types.js';

/**
 * Legacy fallback for a producer that has no authoritative frame: whether most
 * meshes of `batch` start within `threshold` of the origin, in world coordinates.
 */
export function inferWasmRtcApplied(batch: MeshData[], threshold: number): boolean {
  let small = 0;
  let large = 0;
  for (const { positions, origin } of batch) {
    if (positions.length < 3) continue;
    const max = Math.max(
      Math.abs(positions[0] + (origin ? origin[0] : 0)),
      Math.abs(positions[1] + (origin ? origin[1] : 0)),
      Math.abs(positions[2] + (origin ? origin[2] : 0)),
    );
    if (max < threshold) small++;
    else large++;
  }
  return small + large > 0 && small / (small + large) > 0.5;
}

/** Offset of the first vertex with three finite components, or -1. */
function firstFiniteVertex(positions: Float32Array): number {
  for (let i = 0; i + 2 < positions.length; i += 3) {
    if (Number.isFinite(positions[i]) && Number.isFinite(positions[i + 1]) && Number.isFinite(positions[i + 2])) return i;
  }
  return -1;
}

/**
 * How many more meshes of `batch` start within `threshold` of the origin than
 * at or beyond it, by their first finite vertex in world coordinates. A mesh
 * without one does not vote. A sum over all batches is the same in every order,
 * unlike the vote above, which only the first one casts.
 */
export function localMeshMajority(batch: MeshData[], threshold: number): number {
  let lead = 0;
  for (const { positions, origin } of batch) {
    const at = firstFiniteVertex(positions);
    if (at < 0) continue;
    const within = Math.abs(positions[at] + (origin ? origin[0] : 0)) < threshold
      && Math.abs(positions[at + 1] + (origin ? origin[1] : 0)) < threshold
      && Math.abs(positions[at + 2] + (origin ? origin[2] : 0)) < threshold;
    lead += within ? 1 : -1;
  }
  return lead;
}
