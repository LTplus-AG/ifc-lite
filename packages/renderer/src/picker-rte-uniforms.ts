/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Dynamic uniform writers for production RTE object picking. */

import { packPickClip, packPickUniforms } from './pick-uniforms.js';
import { packRteOrigin, type RelativeToEyeSnapshot } from './relative-to-eye.js';
import { packRteClipBox, rtePlaneDistance } from './rte-clip-space.js';
import type { Mesh, PickClipState } from './types.js';

export function writePickUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  scratch: Float32Array,
  clipFlags: Uint32Array,
  viewProj: Float32Array,
  clip?: PickClipState | null,
  expressId = 0,
  slot = 0,
): void {
  scratch.fill(0);
  scratch.set(viewProj, 0);
  scratch[16] = 1; scratch[21] = 1; scratch[26] = 1; scratch[31] = 1;
  packPickClip(clip, scratch, clipFlags, 32);
  clipFlags[1] = expressId;
  device.queue.writeBuffer(buffer, slot * 256, scratch);
}

/** Lanes 0–47 are common to every lane draw except the anchor in clipFlags.y. */
export function packFlatPickFrame(
  scratch: Float32Array,
  clipFlags: Uint32Array,
  transform: Float32Array,
  snapshot: RelativeToEyeSnapshot,
  clip: PickClipState | null | undefined,
): void {
  scratch.set(snapshot.getViewProjection().m, 0);
  scratch.set(transform, 16);
  packPickClip(clip, scratch, clipFlags, 32);
  const camera = snapshot.getCameraWorld();
  packRteClipBox(clip?.clipBox, camera, scratch, 32);
  if (clip?.sectionPlane) scratch[43] = rtePlaneDistance(clip.sectionPlane.distance, clip.sectionPlane.normal, camera);
}

export function writeInstancedPickUniforms(
  device: GPUDevice,
  buffer: GPUBuffer,
  scratch: Float32Array,
  clipFlags: Uint32Array,
  snapshot: RelativeToEyeSnapshot,
  clip?: PickClipState | null,
  wholeIds = false,
): void {
  packPickUniforms(snapshot.getViewProjection().m, clip, scratch, clipFlags);
  clipFlags[2] = wholeIds ? 1 : 0;
  const camera = snapshot.getCameraWorld();
  packRteClipBox(clip?.clipBox, camera, scratch, 16);
  if (clip?.sectionPlane) scratch[27] = rtePlaneDistance(clip.sectionPlane.distance, clip.sectionPlane.normal, camera);
  packRteOrigin(camera, scratch, 32);
  scratch[35] = 0; scratch[39] = 0;
  device.queue.writeBuffer(buffer, 0, scratch);
}

const IDENTITY_MATRIX = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Pack the shared RTE or legacy frame (words 0–47) once before staging flat mesh slots. */
function packFlatPickPassFrame(
  frame: Float32Array,
  clipFlags: Uint32Array,
  viewProj: Float32Array,
  clip: PickClipState | null | undefined,
  snapshot: RelativeToEyeSnapshot | undefined,
): void {
  if (snapshot) {
    packFlatPickFrame(frame, clipFlags, IDENTITY_MATRIX, snapshot, clip);
    return;
  }
  frame.fill(0);
  frame.set(viewProj, 0);
  frame.set(IDENTITY_MATRIX, 16);
  packPickClip(clip, frame, clipFlags, 32);
}

/**
 * Stage one flat mesh into 64-float slot `word` of `staging`. Returns false,
 * writing nothing, for a mesh outside the snapshot's camera-relative envelope:
 * the pick pass draws every visible mesh unculled, and such a mesh cannot be
 * rasterised in this frame, so the caller must skip its draw (#6128).
 */
export function stageFlatPickSlot(
  staging: Float32Array,
  word: number,
  frame: Float32Array,
  clipFlags: Uint32Array,
  originScratch: [number, number, number],
  mesh: Pick<Mesh, 'transform' | 'rteOrigin' | 'expressId'>,
  viewProj: Float32Array,
  clip: PickClipState | null | undefined,
  snapshot: RelativeToEyeSnapshot | undefined,
  framePacked: boolean,
): boolean {
  if (snapshot) {
    let origin = mesh.rteOrigin;
    if (!origin) {
      const m = mesh.transform.m;
      originScratch[0] = m[12]!; originScratch[1] = m[13]!; originScratch[2] = m[14]!;
      origin = originScratch;
    }
    if (!snapshot.tryPackDrawableOrigin(origin, staging, word + 48)) return false;
    if (!framePacked) packFlatPickPassFrame(frame, clipFlags, viewProj, clip, snapshot);
    clipFlags[1] = mesh.expressId;
    // Same-type set preserves the expressId's raw u32 bits, including NaN payloads.
    staging.set(frame, word);
    staging.set(mesh.transform.m, word + 16);
    return true;
  }
  if (!framePacked) packFlatPickPassFrame(frame, clipFlags, viewProj, clip, undefined);
  clipFlags[1] = mesh.expressId;
  staging.set(frame, word);
  staging.fill(0, word + 48, word + 56);
  return true;
}
