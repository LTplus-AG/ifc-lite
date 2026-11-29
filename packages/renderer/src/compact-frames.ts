/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact pages draw in the bucket path's coordinate frame.
 *
 * Both paths put a vertex on the same absolute lattice node (`BATCH_ORIGIN_STEP`, scene-precision.ts),
 * but the shader forms its camera-relative position as `(local + high) + low` in f32
 * (relative-to-eye.wgsl.ts), with `local = node - batch origin`. Two different origins give two
 * different roundings of the same node, so the derivative normal of a sliver, a section cut or a depth
 * near-tie between two faces can come out differently. A bucket batch draws in its model's shared frame
 * (`Scene.sharedFrameOrigins`, the frame of the first batch the model builds), so:
 *
 * - every page draws in its model's shared frame (`pageFrame`), where the coarsest page lattice
 *   (2^-9) holds it; else in the store origin;
 * - while the page code is loaded, every queued batch gives a model without a shared frame the one
 *   its first mesh would give its first bucket (`seedCompactFrames`), before anything is paged: the
 *   frame the bucket path takes from that same mesh when every mesh goes to buckets. Without it the
 *   first f32 mesh to reach a bucket would set it, a later one than with compact geometry off.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactBounds, compactRow } from '@ifc-lite/geometry/compact';
import { ORIGIN_STEP as PAGE_ORIGIN_STEP } from './compact-store.js';
import { unmoved } from './scene-compact-host.js';

type Vec3 = [number, number, number];

/** What the frame rules read and write on the Scene. */
export interface CompactFrameHost {
  sharedFrameOrigins: Map<number, Vec3>;
  modelTranslations: { isPlaced(modelIndex: number): boolean };
  splitMeshForStreaming(mesh: MeshData): MeshData[];
  /** The f32 frame a new bucket would give `mesh` (`Scene.bucketFrame`), undefined when none holds it. */
  bucketFrameOf(mesh: MeshData): Vec3 | undefined;
}

/** The origin a new page of `mesh` (in lattice `window` at `step`) draws in; undefined: the store origin. */
export type PageFrameOf = (mesh: MeshData, window: [number, number, number], step: number) => Vec3 | undefined;

/** Index count past which the bucket path splits a mesh for streaming (`Scene.STREAMING_FRAGMENT_MAX_INDICES`). */
const STREAM_SPLIT_INDICES = 180_000;
/** Same snap as `automaticBatchOrigin` (scene-precision.ts): a bucket frame is a box centre on this lattice. */
const snap = (v: number): number => Math.round(v / PAGE_ORIGIN_STEP) * PAGE_ORIGIN_STEP;

/**
 * The frame a new bucket would give a compact mesh, from its encoder box (f64 `origin + position`,
 * the sums `worldBounds` takes): `automaticBatchOrigin` of the same mesh. Undefined when its origin
 * moved since it was encoded (the box no longer says where it is), or when the bucket path may split
 * it for streaming first (its first piece's box is not known without the source; the welded index
 * count can be below the source's, hence the margin).
 */
function compactAutomaticFrame(mesh: MeshData): Vec3 | undefined {
  const ref = mesh.compact!;
  if (!unmoved(mesh, ref) || compactRow(ref).indexCount > STREAM_SPLIT_INDICES * 0.9) return undefined;
  const b = compactBounds(ref);
  return [snap((b[0] + b[3]) / 2), snap((b[1] + b[4]) / 2), snap((b[2] + b[5]) / 2)];
}

/** Whether the bucket path draws `mesh` with the textured pipeline (`Scene.hasRenderableTexture`): it sets no frame. */
function textured(mesh: MeshData): boolean {
  return Boolean(mesh.uvs) && Boolean(mesh.texture || (mesh.textureRef && mesh.textureBitmap));
}

/**
 * Give each model in `meshes` without a shared frame the one its first mesh would give its first
 * bucket. Called with every queued batch while the page code is loaded, before any is paged; a
 * placed (moved or turned) model, or a first mesh whose frame is not known here, keeps the bucket
 * path's own choice.
 */
export function seedCompactFrames(host: CompactFrameHost, meshes: readonly MeshData[]): void {
  let decided: Set<number> | undefined;
  for (const mesh of meshes) {
    const model = mesh.modelIndex ?? 0;
    if (host.sharedFrameOrigins.has(model) || decided?.has(model)) continue;
    if (textured(mesh)) continue;
    (decided ??= new Set()).add(model);
    if (host.modelTranslations.isPlaced(model)) continue;
    const frame = mesh.compact ? compactAutomaticFrame(mesh) : host.bucketFrameOf(host.splitMeshForStreaming(mesh)[0]);
    if (frame) host.sharedFrameOrigins.set(model, frame);
  }
}

/**
 * The origin a new page of `mesh` draws in: its model's shared bucket frame when that sits on the
 * page lattice and keeps the page window offset `window * step - origin` inside f32's exact range;
 * undefined otherwise (the store origin then).
 */
export function pageFrame(
  shared: ReadonlyMap<number, Vec3>, mesh: MeshData, window: readonly [number, number, number], step: number,
): Vec3 | undefined {
  const frame = shared.get(mesh.modelIndex ?? 0);
  if (!frame) return undefined;
  for (let axis = 0; axis < 3; axis++) {
    if (!Number.isInteger(frame[axis] / PAGE_ORIGIN_STEP)) return undefined;
    // `min + q * step` is exact while both terms stay below 2^24 steps (q < 2^16).
    if (!(Math.abs(window[axis] * step - frame[axis]) < 2 ** 23 * step)) return undefined;
  }
  return [frame[0], frame[1], frame[2]];
}
