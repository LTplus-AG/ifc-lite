/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Scene } from './scene.js';
import type { SceneGpuBatches } from './scene-gpu-batches.js';
import type { PickClipState, Vec3 } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import { isEntityVisible } from './entity-visibility.js';
import {
  type RaycastHit,
  prepareRayDirInv,
  raycastBoundingBoxes,
  raycastTriangles,
  rayIntersectsBox,
} from './scene-raycaster.js';
import { selectBoundingBoxesInRect, type RectangleRteFrame } from './scene-rect-select.js';
import { coldFlatBoxEntries } from './scene-selection-boxes.js';

type SelectionScene = Pick<Scene,
  | 'geometryReleased' | 'snapshots' | 'boundingBoxes' | 'meshDataMap'
  | 'buckets' | 'coldBuckets' | 'modelTranslations'
  | 'instancedEntityMap' | 'instancedTemplates' | 'instancedTemplateCpu'
  | 'getEntityBoundingBox' | 'getInstancedEntityBounds'
  | 'getInstancedMeshDataPieces' | 'getAllMeshDataExpressIds'
>;

function visibleBoxes(scene: SelectionScene) {
  return scene.snapshots.visibleSelectionBoxEntries(
    scene.boundingBoxes, scene.meshDataMap, scene.instancedEntityMap,
    scene.instancedTemplates, scene.instancedTemplateCpu,
  );
}

export function raycastScene(
  scene: SelectionScene,
  batches: SceneGpuBatches | null,
  rayOrigin: Vec3,
  rayDir: Vec3,
  hiddenIds?: Set<number>,
  isolatedIds?: Set<number> | null,
  clip?: PickClipState | null
): RaycastHit | null {
  const { rayDirInv, rayDirSign } = prepareRayDirInv(rayDir);

  // When geometry data has been released, use bounding-box-only raycast.
  if (scene.geometryReleased) {
    const boxes = visibleBoxes(scene);
    const cpu = raycastBoundingBoxes(rayOrigin, rayDir, rayDirInv, rayDirSign, boxes, hiddenIds, isolatedIds, clip);
    return batches ? batches.raycastAgainstCpu(cpu, rayOrigin, rayDir, rayDirInv, rayDirSign, hiddenIds, isolatedIds, clip) : cpu;
  }

  const hiddenModels = scene.snapshots.directHiddenModelIndices();
  // Full triangle-level raycast with bounding-box pre-filter
  const flatHit = raycastTriangles(
    rayOrigin,
    rayDir,
    rayDirInv,
    rayDirSign,
    scene.meshDataMap,
    (id) => scene.getEntityBoundingBox(id),
    hiddenIds,
    isolatedIds,
    clip,
    hiddenModels,
  );

  // Instanced-only occurrences live in the shard, not meshDataMap, so the CPU
  // pick fallback would miss them. Materialize triangles lazily ONLY for
  // entities whose world AABB the ray actually hits (never the whole instanced
  // population), then return whichever hit is closer. (#1238 review)
  let instancedHit: RaycastHit | null = null;
  if (scene.instancedEntityMap.size > 0) {
    const instancedMap = new Map<number, MeshData[]>();
    for (const eid of scene.instancedEntityMap.keys()) {
      if (!isEntityVisible(eid, hiddenIds, isolatedIds)) continue;
      const bounds = scene.getInstancedEntityBounds(eid);
      if (!bounds || !rayIntersectsBox(rayOrigin, rayDirInv, rayDirSign, bounds)) continue;
      const pieces = scene.getInstancedMeshDataPieces(eid, hiddenModels);
      if (pieces && pieces.length > 0) instancedMap.set(eid, pieces);
    }
    if (instancedMap.size > 0) {
      instancedHit = raycastTriangles(
        rayOrigin,
        rayDir,
        rayDirInv,
        rayDirSign,
        instancedMap,
        (id) => scene.getInstancedEntityBounds(id),
        hiddenIds,
        isolatedIds,
        clip,
      );
    }
  }

  // Preserve the flat hit on equal depth, including its model and item identity.
  let cpuHit = instancedHit && (!flatHit || instancedHit.distance < flatHit.distance) ? instancedHit : flatHit;
  if (scene.coldBuckets.size > 0) {
    const coldBoxes = coldFlatBoxEntries(
      scene.buckets, scene.coldBuckets, (m) => scene.modelTranslations.get(m), hiddenModels ?? undefined,
    );
    const coldHit = raycastBoundingBoxes(rayOrigin, rayDir, rayDirInv, rayDirSign, coldBoxes, hiddenIds, isolatedIds, clip);
    if (coldHit && (!cpuHit || coldHit.distance < cpuHit.distance)) cpuHit = coldHit;
  }
  return batches ? batches.raycastAgainstCpu(cpuHit, rayOrigin, rayDir, rayDirInv, rayDirSign, hiddenIds, isolatedIds, clip) : cpuHit;
}

export function selectSceneRect(
  scene: SelectionScene,
  batches: SceneGpuBatches | null,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  viewportWidth: number,
  viewportHeight: number,
  viewProj: Float32Array,
  hiddenIds?: Set<number>,
  isolatedIds?: Set<number> | null,
  clip?: PickClipState | null,
  rte?: RectangleRteFrame | null,
): Set<number> {
  // After release the cache is already the complete set; before it, boxes are
  // computed lazily, so make sure every entity that still has mesh data has
  // one. Same authoritative id set pick() uses, so colour-fused fillers whose
  // id lives only in per-vertex entityIds are not skipped (#1358).
  // Cost shape: `getEntityBoundingBox` walks every vertex of an entity on a
  // miss and memoises into `boundingBoxes`, so the scan is O(total vertices)
  // but one-time — it is the same cache the CPU raycast path warms, and every
  // later drag only pays the O(entities) box loop below. Earlier picks do not
  // necessarily prime all of it, though: the raycast path applies the
  // hiddenIds/isolatedIds filters *before* it calls getEntityBoundingBox (see
  // raycastTriangles in scene-raycaster.ts), so under isolation the first
  // Ctrl+drag can still scan entities no click ever reached.
  if (!scene.geometryReleased) {
    for (const expressId of scene.getAllMeshDataExpressIds()) {
      scene.getEntityBoundingBox(expressId);
    }
  }

  const boxes = visibleBoxes(scene);
  const rect = { x0, y0, x1, y1 };
  const selected = selectBoundingBoxesInRect(boxes, viewProj, rect, viewportWidth, viewportHeight, hiddenIds, isolatedIds, clip, rte);
  if (batches) batches.selectRectInto(selected, viewProj, rect, viewportWidth, viewportHeight, hiddenIds, isolatedIds, clip, rte);
  return selected;
}
