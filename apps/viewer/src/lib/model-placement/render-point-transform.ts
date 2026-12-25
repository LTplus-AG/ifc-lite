/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared render-frame point transform for model-owned overlays (symbolic grids,
 * annotations, 2D drawing grids, and 3D IfcAlignment centerlines, #15099).
 *
 * Composes in the exact order applied to the model's meshes and repeated parts:
 *   1. Federation alignment (`FederatedModel.instanceAlignment?.frame.map`, #14862),
 *   2. Manual heading rotation about `rotation.pivot` (same yaw as `rotation-geometry.ts`),
 *   3. Manual translation (`displayedTranslation`, including any live drag preview).
 */

import type { InstancePointMap } from '@ifc-lite/renderer/core';
import { isZeroRotation, type ModelRotation } from './rotation.js';
import { toRenderTranslation, type Translation } from './translation.js';

export interface ModelRenderPlacement {
  readonly alignmentMap?: InstancePointMap;
  readonly rotation?: ModelRotation;
  readonly translation: Translation;
}

export type RenderPointTransform = (x: number, y: number, z: number) => readonly [number, number, number] | null;

export function isIdentityRenderPlacement(placement: ModelRenderPlacement): boolean {
  return !placement.alignmentMap
    && (!placement.rotation || isZeroRotation(placement.rotation))
    && placement.translation.every((value) => value === 0);
}

export function isPureTranslationPlacement(placement: ModelRenderPlacement): boolean {
  return !placement.alignmentMap && (!placement.rotation || isZeroRotation(placement.rotation));
}

export function buildRenderPointTransform(placement: ModelRenderPlacement): RenderPointTransform | null {
  if (isIdentityRenderPlacement(placement)) return null;
  const map = placement.alignmentMap;
  const rot = placement.rotation && !isZeroRotation(placement.rotation) ? placement.rotation : null;
  const cos = rot ? Math.cos(rot.angle) : 1;
  const sin = rot ? Math.sin(rot.angle) : 0;
  const [px, , pz] = rot ? toRenderTranslation(rot.pivot) : [0, 0, 0];
  const [tx, ty, tz] = toRenderTranslation(placement.translation);
  return (x: number, y: number, z: number) => {
    let ax = x, ay = y, az = z;
    if (map) {
      const mapped = map(x, y, z);
      if (!mapped) return null;
      [ax, ay, az] = mapped;
    }
    if (rot) {
      const dx = ax - px, dz = az - pz;
      ax = px + dx * cos + dz * sin;
      az = pz - dx * sin + dz * cos;
    }
    return [ax + tx, ay + ty, az + tz] as const;
  };
}
