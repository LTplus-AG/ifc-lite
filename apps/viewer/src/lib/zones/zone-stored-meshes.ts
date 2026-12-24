/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OPFS stored flat-mesh readback for zone volume apportionment and zone
 * geometry splitting (#14770), through the canonical PR #14831 readback APIs.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import {
  assertBoundInPlace,
  assertModelShapesComplete,
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesUnreadableError,
  readStoredModels,
  type StoredBinding,
  type StoredMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { placedMesh } from '@/lib/model-placement/placed-geometry';
import { displayedTranslation } from '@/lib/model-placement/state';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { useViewerStore, type ViewerState } from '@/store';

export interface ZoneStoredPieces {
  readonly bound: StoredBinding;
  readonly stored: StoredMeshes;
  readonly piecesByGlobalId: ReadonlyMap<number, MeshData[]>;
  readonly flatMeshesByModel: ReadonlyMap<string, readonly MeshData[]>;
}

/** Models in the store that own at least one element in `globalIds`. */
export function zoneModelIdsForElements(state: ViewerState, globalIds: Iterable<number>): string[] {
  const ids = new Set<string>();
  for (const globalId of globalIds) {
    const ref = state.resolveGlobalIdFromModels(globalId) ?? resolveEntityRef(globalId);
    if (ref?.modelId && state.models.has(ref.modelId)) ids.add(ref.modelId);
  }
  return [...ids];
}

/** Refuse a synchronous caller that skipped reading stored flat meshes for a reopened model. */
export function assertNoUnreadStoredModels(state: ViewerState, globalIds: Iterable<number>): void {
  for (const modelId of zoneModelIdsForElements(state, globalIds)) {
    const model = state.models.get(modelId);
    if (model && keepsFlatMeshesStored(model)) {
      throw new ModelShapesUnreadableError(model, new Error('The stored meshes were not read before this zone operation'));
    }
  }
}

/**
 * Bind and read stored flat meshes for every reopened model owning any element
 * in `globalIds`. Returns `null` when none of those models keep flat meshes in OPFS.
 */
export async function readZoneStoredPieces(globalIds: Iterable<number>): Promise<ZoneStoredPieces | null> {
  const initial = useViewerStore.getState();
  const modelIds = zoneModelIdsForElements(initial, globalIds);
  if (modelIds.length === 0) return null;
  const bound = bindStoredModels(modelIds);
  if (!bound) return null;

  const stored = await readStoredModels(bound);
  assertBoundInPlace(bound);

  const state = useViewerStore.getState();
  const piecesByGlobalId = new Map<number, MeshData[]>();
  const flatMeshesByModel = new Map<string, readonly MeshData[]>();
  for (const [modelId, read] of stored.flat) {
    const model = state.models.get(modelId);
    if (!model) continue;
    const resident = model.geometryResult?.meshes ?? [];
    const merged = mergeStoredFlatMeshes(state, modelId, read, resident);
    assertModelShapesComplete(state, model, merged, merged.length, true);
    flatMeshesByModel.set(modelId, merged);
    const translation = displayedTranslation(state.modelPlacement, modelId);
    for (const mesh of merged) {
      const placed = placedMesh(mesh, translation);
      const list = piecesByGlobalId.get(placed.expressId);
      if (list) list.push(placed);
      else piecesByGlobalId.set(placed.expressId, [placed]);
    }
  }
  return { bound, stored, piecesByGlobalId, flatMeshesByModel };
}

/** Verify bound reopened models stayed intact and in place across async zone work. */
export function verifyZoneStoredPieces(loaded: ZoneStoredPieces): void {
  assertBoundInPlace(loaded.bound);
  const state = useViewerStore.getState();
  for (const [modelId, merged] of loaded.flatMeshesByModel) {
    const model = state.models.get(modelId);
    if (model) assertModelShapesComplete(state, model, merged, merged.length, true);
  }
}

/** World-space mesh pieces for one element from pre-read stored meshes or the live scene. */
export function resolveZoneMeshPieces(globalId: number, loaded: ZoneStoredPieces | null): MeshData[] | null {
  const fromStored = loaded?.piecesByGlobalId.get(globalId);
  if (fromStored && fromStored.length > 0) return fromStored;
  const scene = getGlobalRenderer()?.getScene();
  if (!scene) return null;
  const pieces = scene.getMeshDataPieces(globalId) ?? scene.getInstancedMeshDataPieces?.(globalId);
  return pieces && pieces.length > 0 ? pieces : null;
}
