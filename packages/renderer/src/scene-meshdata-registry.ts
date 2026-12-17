/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Mesh } from './types.js';
import { destroyGpuResources } from './scene-geometry.js';
import type { PrecisionBucket } from './scene-bucket-routing.js';
import type { ModelTranslations } from './model-translation.js';
import type { DerivedMeshProvenance } from './scene-derived-mesh-provenance.js';
import { isEntityVisible } from './entity-visibility.js';

export type MergeSameColorPiecesFn = (
  pieces: readonly MeshData[],
  expressId: number,
  mergedOrigin: [number, number, number] | undefined,
) => MeshData | null;

export interface SceneMeshDataRegistryOwner {
  removeMeshesWhere(remove: (mesh: Mesh) => boolean): number;
  bumpPickGeometryRevision(): void;
  iterateFlatMeshData(): IterableIterator<MeshData>;
  getAllInstancedMeshData(): MeshData[];
}

export interface SceneMeshDataRegistryHost {
  readonly scene: SceneMeshDataRegistryOwner;
  meshes: Mesh[];
  readonly meshDataMap: Map<number, MeshData[]>;
  readonly meshDataBucket: Map<MeshData, PrecisionBucket>;
  readonly modelTranslations: ModelTranslations;
  readonly derivedMeshProvenance: DerivedMeshProvenance;
  readonly geometryReleased: boolean;
  readonly iterateInstancedMeshData: () => IterableIterator<MeshData>;
}

/** Dispose hydrated individual meshes except those matching the keep set/filters. */
export function disposeHydratedMeshesExceptInScene(
  owner: SceneMeshDataRegistryOwner,
  keep: ReadonlySet<number>,
  keepModelIndex?: number,
  itemFilterExpressId?: number,
  itemFilterItemId?: number,
): number {
  return owner.removeMeshesWhere((mesh) => mesh.hydrated === true && !(keep.has(mesh.expressId)
    && (keepModelIndex === undefined || mesh.modelIndex === keepModelIndex)
    && (itemFilterExpressId === undefined || mesh.expressId !== itemFilterExpressId || mesh.geometryItemId === itemFilterItemId)));
}

/** Destroy and drop every individual mesh `remove` names, leaving the array identity untouched when 0 are removed. */
export function removeMeshesWhereInScene(host: SceneMeshDataRegistryHost, remove: (mesh: Mesh) => boolean): number {
  const kept = host.meshes.filter((mesh) => !remove(mesh) || (destroyGpuResources(mesh), false));
  const removed = host.meshes.length - kept.length;
  if (removed > 0) host.meshes = kept;
  return removed;
}

/** Register flat MeshData under its expressId (or every vertex expressId for color-merged batches). */
export function addMeshDataToScene(host: SceneMeshDataRegistryHost, meshData: MeshData): void {
  meshData = host.modelTranslations.placeMesh(meshData);
  host.scene.bumpPickGeometryRevision();
  const map = host.meshDataMap;
  if (meshData.entityIds && meshData.entityIds.length > 0) {
    const seen = new Set<number>();
    for (let i = 0; i < meshData.entityIds.length; i++) {
      const eid = meshData.entityIds[i];
      if (seen.has(eid)) continue;
      seen.add(eid);
      const existing = map.get(eid);
      if (existing) existing.push(meshData);
      else map.set(eid, [meshData]);
    }
    return;
  }
  const existing = map.get(meshData.expressId);
  if (existing) existing.push(meshData);
  else map.set(meshData.expressId, [meshData]);
}

/** Look up and optionally merge MeshData pieces for `expressId` (and optional `modelIndex`). */
export function getMeshDataFromScene(
  host: SceneMeshDataRegistryHost,
  expressId: number,
  modelIndex: number | undefined,
  mergeSameColorPieces: MergeSameColorPiecesFn,
): MeshData | undefined {
  let pieces = host.meshDataMap.get(expressId);
  if (!pieces || pieces.length === 0) return undefined;

  if (modelIndex !== undefined) {
    pieces = pieces.filter((p) => p.modelIndex === modelIndex);
    if (pieces.length === 0) return undefined;
  }

  const provenance = host.derivedMeshProvenance;
  if (pieces.length === 1) {
    const single = pieces[0];
    if (single.entityIds) return provenance.extract(single, expressId);
    return single;
  }

  if (pieces.some((p) => p.entityIds)) {
    const extracted: MeshData[] = [];
    for (const piece of pieces) {
      if (piece.entityIds) {
        const ex = provenance.extract(piece, expressId);
        if (ex) extracted.push(ex);
      } else {
        extracted.push(piece);
      }
    }
    if (extracted.length === 0) return undefined;
    if (extracted.length === 1) return extracted[0];
    pieces = extracted;
  }

  const firstOrigin = pieces[0].origin;
  const translations = host.modelTranslations;
  const bucketMap = host.meshDataBucket;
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
  if (!merged) return pieces[0];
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
  scene: { readonly meshDataMap: Map<number, MeshData[]>; readonly meshDataBucket: Map<MeshData, PrecisionBucket> },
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
export function forEachMeshDataInScene(host: SceneMeshDataRegistryHost, visit: (md: MeshData) => void): void {
  for (const piece of host.scene.iterateFlatMeshData()) visit(piece);
  if (!host.geometryReleased) for (const piece of host.scene.getAllInstancedMeshData()) visit(piece);
}

/** Lazily yield every flat and (while unreleased) instanced CPU MeshData piece. */
export function* iterateMeshDataInScene(host: SceneMeshDataRegistryHost): IterableIterator<MeshData> {
  yield* host.scene.iterateFlatMeshData();
  if (!host.geometryReleased) yield* host.iterateInstancedMeshData();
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

/** Return flat pieces for `expressId` filtered by optional `modelIndex` and `itemId` (#4382). */
export function getMeshDataPiecesFromScene(
  host: SceneMeshDataRegistryHost,
  expressId: number,
  modelIndex?: number,
  itemId?: number,
): MeshData[] | undefined {
  let pieces = host.meshDataMap.get(expressId);
  if (!pieces || pieces.length === 0) return undefined;
  if (modelIndex !== undefined) {
    pieces = pieces.filter((p) => p.modelIndex === modelIndex);
    if (pieces.length === 0) return undefined;
  }
  if (itemId !== undefined) pieces = pieces.filter((p) => p.geometryItemId === itemId);
  if (pieces.length === 0) return undefined;
  if (pieces.some((p) => p.entityIds)) {
    const provenance = host.derivedMeshProvenance;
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
  return pieces;
}
