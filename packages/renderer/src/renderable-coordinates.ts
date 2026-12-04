/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';

/** Smallest magnitude `Math.fround` rounds to Infinity: the midpoint above the largest f32. */
const F32_OVERFLOW = 2 ** 128 - 2 ** 103;

/** Coordinates accepted by the finite float32 GPU translation boundary:
 * `Number.isFinite(Math.fround(v))` for each, decided without rounding. */
export function renderableCoordinates(values: readonly number[]): boolean {
  return values.length === 3 && drawableOrigin(values[0], values[1], values[2]);
}

/** Whether a mesh whose placed origin (origin plus model translation) is
 * (x, y, z) can be drawn at all. The scene's admission and the model bounds
 * both apply this one rule, so bounds never disagree with what is drawn (#12668). */
export function drawableOrigin(x: number, y: number, z: number): boolean {
  return Math.abs(x) < F32_OVERFLOW && Math.abs(y) < F32_OVERFLOW && Math.abs(z) < F32_OVERFLOW;
}

/** Whether an inline cloud renders: it has points (a streamed scan's
 * descriptor has none) and its optional origin can cross the GPU boundary.
 * Dependency-free, so the core entry's pick key uses it without loading a
 * point-cloud module. Pick identity and the viewer's class histogram use it;
 * uploads apply its two halves separately (setAssets drops clouds with no points, bulk uploads skip
 * a bad origin with a warning) (#10094). */
export function isRenderablePointCloud(asset: { origin?: readonly number[] | null; chunk: { pointCount: number } }): boolean {
  return asset.chunk.pointCount > 0 && (asset.origin == null || renderableCoordinates(asset.origin));
}

/** Drop only refused meshes and report each affected append once. */
export function filterRefusedMeshes(meshes: MeshData[], refuses: (mesh: MeshData) => boolean): MeshData[] {
  let refused: Set<MeshData> | undefined;
  let refusedEntries = 0;
  for (const mesh of meshes) {
    if (!refuses(mesh)) continue;
    (refused ??= new Set()).add(mesh);
    refusedEntries++;
  }
  if (!refused) return meshes;

  const ids = new Set(Array.from(refused, (mesh) => mesh.expressId));
  const [first] = ids;
  console.warn(`[Scene] ${refusedEntries} mesh(es) of entity #${first}${ids.size > 1 ? ` and ${ids.size - 1} other(s)` : ''} have a placed origin past f32 range; skipped`);
  return meshes.filter((mesh) => !refused.has(mesh));
}
