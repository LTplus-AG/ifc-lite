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

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import type { InstancePointMap } from '@ifc-lite/renderer/core';
import type { FederatedModel } from '@/store/types';
import { isZeroRotation, type ModelRotation } from './rotation.js';
import { toRenderTranslation, type Translation } from './translation.js';

type OverlayPlacementModel = Pick<
  FederatedModel,
  'nativeCoordinateInfo' | 'instanceAlignment' | 'preAlignment' | 'geometryResult'
>;

/**
 * The native pre-alignment coordinate frame in which a model's source overlays
 * (symbolic grids/annotations and 3D IfcAlignment curves) should be parsed (#15099).
 *
 * Stays in the model's original small-coordinate frame even after
 * `convergeFederationRtcFrame` rebases `preAlignment` or `geometryResult` onto a
 * distant shared RTC anchor, and across any number of subsequent realignments.
 */
export function overlaySourceCoordinateInfo(model: OverlayPlacementModel): CoordinateInfo | undefined {
  if (model.nativeCoordinateInfo) return model.nativeCoordinateInfo;
  if (model.instanceAlignment) {
    return model.instanceAlignment.sourceCoordinateInfo
      ?? model.preAlignment?.coordinateInfo
      ?? model.geometryResult?.coordinateInfo;
  }
  return model.geometryResult?.coordinateInfo;
}

/**
 * Render-frame point map from `overlaySourceCoordinateInfo(model)` into the model's
 * current live render frame (`geometryResult.coordinateInfo`) (#15099).
 *
 * Composes any f64 RTC offset between the immutable native parse frame and the
 * snapshot/live frame before applying `instanceAlignment.frame.map`.
 */
export function overlayAlignmentMap(model: OverlayPlacementModel): InstancePointMap | undefined {
  const map = model.instanceAlignment?.frame.map;
  const nativeInfo = overlaySourceCoordinateInfo(model);
  const inputInfo = model.instanceAlignment
    ? (model.preAlignment?.coordinateInfo ?? model.instanceAlignment.sourceCoordinateInfo)
    : model.geometryResult?.coordinateInfo;
  if (!nativeInfo || !inputInfo) return map;
  const nativeOffset = totalYupOffset(nativeInfo);
  const inputOffset = totalYupOffset(inputInfo);
  const dx = inputOffset.x - nativeOffset.x;
  const dy = inputOffset.y - nativeOffset.y;
  const dz = inputOffset.z - nativeOffset.z;
  if (dx === 0 && dy === 0 && dz === 0) return map;
  if (!map) return (x, y, z) => [x - dx, y - dy, z - dz];
  return (x, y, z) => map(x - dx, y - dy, z - dz);
}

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
