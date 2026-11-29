/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact pages draw in the bucket path's coordinate frame.
 *
 * Both paths put a vertex on the same absolute lattice node (`BATCH_ORIGIN_STEP`, scene-precision.ts),
 * but the shader forms its camera-relative position as `(local + high) + low` in f32
 * (relative-to-eye.wgsl.ts), with `local = node - batch origin`. Two different origins give two
 * different roundings of the same node, so a section cut or a depth near-tie between two faces can come
 * out differently (#11907: Holter's section view, 0.40% of its pixels). A bucket batch draws in its
 * model's shared frame (`Scene.sharedFrame`): the frame its batches already use, else the model's own
 * (`MODEL_FRAME`) for geometry within `MODEL_FRAME_REACH` of it. A page takes the same frame; one whose
 * frame is not on the coarsest page lattice (2^-9), or too far from it for f32, keeps the store origin.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactMeshBounds } from '@ifc-lite/geometry/compact';
// The coarsest compact lattice step (level 9): a page origin on it keeps every level's window offset exact.
import { ORIGIN_STEP as PAGE_ORIGIN_STEP } from './compact-store.js';

type Vec3 = [number, number, number];

/** The origin a new page of `mesh` (in lattice `window` at `step`) draws in; undefined: the store origin. */
export type PageFrameOf = (mesh: MeshData, window: [number, number, number], step: number) => Vec3 | undefined;

/** `MODEL_FRAME_REACH` (scene-precision.ts, not imported into this lazily loaded chunk; compact-frames.test.ts pins it). */
const MODEL_FRAME_REACH = 1024;
/**
 * The origin a new page of `mesh` draws in: its model's shared bucket frame, or, while the model has
 * none, its own frame (0, 0, 0; a page never holds a placed model's mesh) when the mesh's box lies within
 * the reach the bucket path gives it (`meshesNearFrame`'s test of a compact mesh). A page that takes the
 * model's own frame records it as the shared one, so a later bucket batch (a far f32 mesh that would
 * otherwise frame itself) draws in it too. Undefined (the store origin) when that frame is off the page
 * lattice or leaves the page window offset `window * step - origin` outside f32's exact range.
 */
export function pageFrame(
  shared: Map<number, Vec3>, mesh: MeshData, window: readonly [number, number, number], step: number,
): Vec3 | undefined {
  const model = mesh.modelIndex ?? 0;
  let frame = shared.get(model);
  if (!frame) {
    const box = compactMeshBounds(mesh);
    if (!box || !box.every((v) => Math.abs(v) <= MODEL_FRAME_REACH)) return undefined;
    frame = [0, 0, 0];
  }
  for (let axis = 0; axis < 3; axis++) {
    if (!Number.isInteger(frame[axis] / PAGE_ORIGIN_STEP)) return undefined;
    // `min + q * step` is exact while both terms stay below 2^24 steps (q < 2^16).
    if (!(Math.abs(window[axis] * step - frame[axis]) < 2 ** 23 * step)) return undefined;
  }
  if (!shared.has(model)) shared.set(model, frame);
  return [frame[0], frame[1], frame[2]];
}
