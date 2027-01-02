/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileScene } from '@/lib/file-scene';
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

function foldFlatPiecesBox(
  pieces: readonly { positions: Float32Array; origin?: [number, number, number] }[],
): { min: [number, number, number]; max: [number, number, number] } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const piece of pieces) {
    const ox = piece.origin?.[0] ?? 0;
    const oy = piece.origin?.[1] ?? 0;
    const oz = piece.origin?.[2] ?? 0;
    const pos = piece.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i] + ox, y = pos[i + 1] + oy, z = pos[i + 2] + oz;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    }
  }
  return Number.isFinite(minX) ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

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
  const file = fileScene(scene);
  if (typeof scene.getAllMeshDataExpressIds === 'function') {
    for (const globalId of file.getAllMeshDataExpressIds()) {
      const bbox = file.getEntityBoundingBox(globalId);
      if (bbox && !add(globalId, [bbox.min.x, bbox.min.y, bbox.min.z], [bbox.max.x, bbox.max.y, bbox.max.z])) return null;
      // Mixed flat+instanced entities can have their cached scene AABB seeded by
      // instanced upload before flat pieces are folded; union resident flat pieces
      // so first opening matches OPFS reopen.
      if (scene.getInstancedEntityBounds?.(globalId)) {
        const flatPieces = file.getMeshDataPieces?.(globalId);
        const flatBox = flatPieces ? foldFlatPiecesBox(flatPieces) : null;
        if (flatBox && !add(globalId, flatBox.min, flatBox.max)) return null;
      }
    }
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
  return Array.from(byId.values()).sort((a, b) => a.globalId - b.globalId);
}
