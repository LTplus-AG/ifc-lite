/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import type { ViewerState } from '@/store';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import type { ElementAABB } from './types';

type ZoneBoundsState = Pick<
  ViewerState,
  'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId' | 'modelPlacement'
>;
type ZoneBoundsScene = ReturnType<Renderer['getScene']>;

/**
 * Gather world-space AABBs across the live Scene and any OPFS-stored flat
 * elements. When `maxElements` is set, stops as soon as the distinct element
 * count exceeds it and returns `null`.
 */
export function gatherZoneElementBounds(
  state: ZoneBoundsState,
  scene?: ZoneBoundsScene,
): ElementAABB[];
export function gatherZoneElementBounds(
  state: ZoneBoundsState,
  scene: ZoneBoundsScene | undefined,
  maxElements: number,
): ElementAABB[] | null;
export function gatherZoneElementBounds(
  state: ZoneBoundsState,
  scene: ZoneBoundsScene | undefined = getGlobalRenderer()?.getScene(),
  maxElements?: number,
): ElementAABB[] | null {
  if (!scene) return [];
  const byId = new Map<number, ElementAABB>();
  const add = (globalId: number, min: [number, number, number], max: [number, number, number]): boolean => {
    const prev = byId.get(globalId);
    if (!prev) {
      if (maxElements !== undefined && byId.size >= maxElements) return false;
      byId.set(globalId, { globalId, min, max });
      return true;
    }
    byId.set(globalId, {
      globalId,
      min: [Math.min(prev.min[0], min[0]), Math.min(prev.min[1], min[1]), Math.min(prev.min[2], min[2])],
      max: [Math.max(prev.max[0], max[0]), Math.max(prev.max[1], max[1]), Math.max(prev.max[2], max[2])],
    });
    return true;
  };
  for (const globalId of scene.getAllMeshDataExpressIds()) {
    const bbox = scene.getEntityBoundingBox(globalId);
    if (!bbox) continue;
    if (!add(globalId, [bbox.min.x, bbox.min.y, bbox.min.z], [bbox.max.x, bbox.max.y, bbox.max.z])) return null;
  }
  for (const model of state.models.values()) {
    const [dx, dy, dz] = toRenderTranslation(displayedTranslation(state.modelPlacement, model.id));
    for (const { globalId, renderBox } of storedFlatElements(state, model)) {
      if (!renderBox) continue;
      if (!add(
        globalId,
        [renderBox.min[0] + dx, renderBox.min[1] + dy, renderBox.min[2] + dz],
        [renderBox.max[0] + dx, renderBox.max[1] + dy, renderBox.max[2] + dz],
      )) return null;
    }
  }
  return Array.from(byId.values());
}
