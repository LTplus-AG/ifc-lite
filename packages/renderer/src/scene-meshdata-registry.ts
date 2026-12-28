/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Mesh } from './types.js';
import { destroyGpuResources } from './scene-geometry.js';
import { mergeSameColorPieces } from './scene-mesh-pieces.js';
import type { DerivedMeshProvenance } from './scene-derived-mesh-provenance.js';
import { isEntityVisible } from './entity-visibility.js';
import type { Scene } from './scene.js';

export interface SceneMeshDataRegistryBridge {
  derivedMeshProvenance(scene: Scene): DerivedMeshProvenance;
  iterateInstancedMeshData(scene: Scene): IterableIterator<MeshData>;
}

/** Dispose hydrated individual meshes except those matching the keep set/filters. */
export function disposeHydratedMeshesExceptInScene(
  scene: Pick<Scene, 'removeMeshesWhere'>,
  keep: ReadonlySet<number>,
  keepModelIndex?: number,
  itemFilterExpressId?: number,
  itemFilterItemId?: number,
): number {
  return scene.removeMeshesWhere((mesh) => mesh.hydrated === true && !(keep.has(mesh.expressId)
    && (keepModelIndex === undefined || mesh.modelIndex === keepModelIndex)
    && (itemFilterExpressId === undefined || mesh.expressId !== itemFilterExpressId || mesh.geometryItemId === itemFilterItemId)));
}

/** Destroy and drop every individual mesh `remove` names, leaving the array identity untouched when 0 are removed. */
export function removeMeshesWhereInScene(scene: Pick<Scene, 'meshes'>, remove: (mesh: Mesh) => boolean): number {
  const kept = scene.meshes.filter((mesh) => !remove(mesh) || (destroyGpuResources(mesh), false));
  const removed = scene.meshes.length - kept.length;
  if (removed > 0) scene.meshes = kept;
  return removed;
}

/** Register flat MeshData under its expressId (or every vertex expressId for color-merged batches). */
export function addMeshDataToScene(
  scene: Pick<Scene, 'modelTranslations' | 'bumpPickGeometryRevision' | 'meshDataMap' | 'boundingBoxes' | 'flatBoundsUnfolded'>,
  meshData: MeshData,
): void {
  meshData = scene.modelTranslations.placeMesh(meshData);
  scene.bumpPickGeometryRevision('keep');
  registerPlacedMesh(scene.meshDataMap, meshData, scene.boundingBoxes, scene.flatBoundsUnfolded);
}

/** Register an already placed piece. The caller invalidates picking once per upload. */
export function registerPlacedMesh(
  map: Map<number, MeshData[]>,
  meshData: MeshData,
  boundingBoxes?: ReadonlyMap<number, unknown>,
  flatBoundsUnfolded?: Set<number>,
): void {
  // For color-merged batches with per-vertex entityIds, register the mesh
  // under EVERY unique entity so picking/visibility/selection can find it.
  if (meshData.entityIds && meshData.entityIds.length > 0) {
    const seen = new Set<number>();
    for (let i = 0; i < meshData.entityIds.length; i++) {
      const eid = meshData.entityIds[i];
      if (seen.has(eid)) continue;
      seen.add(eid);
      const existing = map.get(eid);
      if (existing) existing.push(meshData);
      else map.set(eid, [meshData]);
      if (boundingBoxes?.has(eid)) flatBoundsUnfolded?.add(eid);
    }
    return;
  }
  const existing = map.get(meshData.expressId);
  if (existing) existing.push(meshData);
  else map.set(meshData.expressId, [meshData]);
  if (boundingBoxes?.has(meshData.expressId)) flatBoundsUnfolded?.add(meshData.expressId);
}

/** Return flat pieces for `expressId` filtered by optional `modelIndex` and `itemId` (#4382). */
export function getMeshDataPiecesFromScene(
  scene: Scene,
  bridge: SceneMeshDataRegistryBridge,
  expressId: number,
  modelIndex?: number,
  itemId?: number,
): MeshData[] | undefined {
  let pieces = scene.meshDataMap.get(expressId);
  if (!pieces || pieces.length === 0) return undefined;
  if (modelIndex !== undefined) {
    pieces = pieces.filter((p) => p.modelIndex === modelIndex);
    if (pieces.length === 0) return undefined;
  }
  if (itemId !== undefined) {
    pieces = pieces.filter((p) => p.geometryItemId === itemId);
    if (pieces.length === 0) return undefined;
  }
  // For color-merged batches, extract only this entity's vertices so
  // selection highlighting is per-entity, not the entire merged batch.
  if (!pieces.some((p) => p.entityIds)) return pieces;
  const provenance = bridge.derivedMeshProvenance(scene);
  const extracted: MeshData[] = [];
  for (const piece of pieces) {
    if (piece.entityIds) {
      const ex = provenance.extract(piece, expressId);
      if (ex) extracted.push(ex);
    } else {
      extracted.push(piece);
    }
  }
  return extracted.length > 0 ? extracted : undefined;
}

/** Look up and optionally merge MeshData pieces for `expressId` (and optional `modelIndex`). */
export function getMeshDataFromScene(
  scene: Scene,
  bridge: SceneMeshDataRegistryBridge,
  expressId: number,
  modelIndex?: number,
): MeshData | undefined {
  const pieces = getMeshDataPiecesFromScene(scene, bridge, expressId, modelIndex);
  if (!pieces) return undefined;
  if (pieces.length === 1) return pieces[0];

  // A cross-bucket singular result keeps the historical representative merge
  // (all triangles, no provenance); precise callers use the pieces accessor.
  const provenance = bridge.derivedMeshProvenance(scene);
  const firstOrigin = pieces[0].origin;
  const translations = scene.modelTranslations;
  const bucketMap = scene.meshDataBucket;
  const firstSource = provenance.placedSourceFor(pieces[0], translations);
  const firstBucket = bucketMap.get(firstSource);
  const sameBucket = pieces.every((piece) => bucketMap.get(provenance.placedSourceFor(piece, translations)) === firstBucket);
  const sameFrame = pieces.every((piece) => piece.origin?.[0] === firstOrigin?.[0]
    && piece.origin?.[1] === firstOrigin?.[1] && piece.origin?.[2] === firstOrigin?.[2]);
  const precisionPlaceable = sameBucket || (!firstBucket && sameFrame);
  const mergedOrigin = precisionPlaceable
    ? firstBucket?.batchedMesh?.origin ?? firstBucket?.frameOrigin ?? firstOrigin ?? [0, 0, 0]
    : undefined;
  const merged = mergeSameColorPieces(pieces, expressId, mergedOrigin);
  if (!merged) return pieces[0]; // colours differ: keep the first piece's (multi-material elements)
  // The common frame is explicit above. Keep a source only when every part
  // belongs to the same live bucket; an arbitrary source would give a merged
  // result the wrong quantization/frame after a re-batch.
  if (firstBucket && precisionPlaceable) provenance.remember(merged, firstSource);
  return merged;
}

/** Check whether any flat MeshData exists for `expressId` (optionally scoped by `modelIndex`). */
export function hasMeshDataInMap(
  meshDataMap: Map<number, MeshData[]>,
  expressId: number,
  modelIndex?: number,
): boolean {
  const pieces = meshDataMap.get(expressId);
  if (!pieces || pieces.length === 0) return false;
  if (modelIndex === undefined) return true;
  return pieces.some((p) => p.modelIndex === modelIndex);
}

/** Stop-early count check for visible entities in `meshDataMap` without allocating (#6392). */
export function visibleMeshDataEntitiesExceedInMap(
  meshDataMap: Map<number, MeshData[]>,
  limit: number,
  hiddenIds?: ReadonlySet<number> | null,
  isolatedIds?: ReadonlySet<number> | null,
): boolean {
  let count = 0;
  for (const expressId of meshDataMap.keys()) {
    if (isEntityVisible(expressId, hiddenIds, isolatedIds) && ++count > limit) return true;
  }
  return false;
}

/** Visit each batch-owned flat MeshData piece once (deduplicated by identity, reading live bucket map). */
export function forEachFlatMeshDataInScene(
  scene: Pick<Scene, 'meshDataMap' | 'meshDataBucket'>,
  visit: (md: MeshData) => void,
): void {
  const seen = new Set<MeshData>();
  for (const pieces of scene.meshDataMap.values()) {
    for (const piece of pieces) {
      if (!seen.has(piece) && scene.meshDataBucket.has(piece)) {
        seen.add(piece);
        visit(piece);
      }
    }
  }
}

/** Visit every flat and (while unreleased) instanced CPU MeshData piece once. */
export function forEachMeshDataInScene(
  scene: Pick<Scene, 'iterateFlatMeshData' | 'geometryReleased' | 'getAllInstancedMeshData'>,
  visit: (md: MeshData) => void,
): void {
  // Keep the synchronous visitor's snapshot of instanced occurrences.
  for (const piece of scene.iterateFlatMeshData()) visit(piece);
  if (!scene.geometryReleased) for (const piece of scene.getAllInstancedMeshData()) visit(piece);
}

/** Lazily yield every flat and (while unreleased) instanced CPU MeshData piece. */
export function* iterateMeshDataInScene(
  scene: Scene,
  bridge: SceneMeshDataRegistryBridge,
): IterableIterator<MeshData> {
  yield* scene.iterateFlatMeshData();
  if (!scene.geometryReleased) yield* bridge.iterateInstancedMeshData(scene);
}

/** Lazily yield every deduplicated flat MeshData piece from `meshDataMap`. */
export function* iterateFlatMeshDataInMap(meshDataMap: Map<number, MeshData[]>): IterableIterator<MeshData> {
  const seen = new Set<MeshData>();
  for (const pieces of meshDataMap.values()) {
    for (const piece of pieces) {
      if (seen.has(piece)) continue;
      seen.add(piece);
      yield piece;
    }
  }
}
