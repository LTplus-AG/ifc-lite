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
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredModels,
  type StoredBinding,
  type StoredMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { pendingStoredSceneIds, storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { zoneSetRevision } from '@/lib/zones/apportionment-cache';
import { zoneAssignmentSignature } from '@/lib/zones/assignment-signature';
import type { ZoneSet } from '@/lib/zones/types';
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

/**
 * Refuse whenever any reopened model's stored flat shapes are displaced (turned
 * or moved to a shared frame): its flat elements were omitted from
 * `zoneAssignments`, so proceeding would silently omit them from a zone volume
 * table, write-back, or GLB export.
 */
export function assertNoDisplacedStoredModels(state: ViewerState): void {
  for (const model of state.models.values()) {
    if (storedShapesDisplaced(state, model)) {
      throw new ModelShapesUnreadableError(model, undefined, 'modelLoad.shapesDisplaced');
    }
  }
}

/** Refuse a synchronous caller that skipped reading stored flat meshes for a reopened model. */
export function assertNoUnreadStoredModels(state: ViewerState, globalIds: Iterable<number>): void {
  assertNoDisplacedStoredModels(state);
  for (const modelId of zoneModelIdsForElements(state, globalIds)) {
    const model = state.models.get(modelId);
    if (model && keepsFlatMeshesStored(model)) {
      throw new ModelShapesUnreadableError(model, new Error('The stored meshes were not read before this zone operation'));
    }
  }
}

/** Wait for any in-flight early-draw stored-scene read and ensure zone assignments are current. */
export async function awaitZoneSceneReady(
  refreshAssignments?: (waited: boolean) => void,
  signal?: AbortSignal,
  captured?: Promise<unknown>,
): Promise<void> {
  signal?.throwIfAborted();
  let waited = false;
  if (captured) {
    await captured;
    waited = true;
    signal?.throwIfAborted();
  }
  const pending = storedSceneRead(signal);
  if (pending) {
    await pending;
    waited = true;
    signal?.throwIfAborted();
  }
  refreshAssignments?.(waited);
}

interface PinnedModelStore {
  readonly store: unknown;
  readonly geometryResult: unknown;
  readonly idOffset: number;
}

export interface PreWaitZoneContext {
  readonly hadSet: boolean;
  readonly revision: string;
  readonly name: string;
  readonly pendingIds: ReadonlySet<string>;
  readonly existingStores: ReadonlyMap<string, PinnedModelStore>;
  readonly legacyStore: unknown;
  readonly existingMutationViews: ReadonlyMap<string, unknown>;
}

/**
 * Pin the requested zone set and every already-loaded model store before
 * waiting on in-flight `storedSceneRead` publications. Only models already
 * pending when the action started may publish during the wait; replacing an
 * existing model or editing the zone set causes the wait to refuse.
 */
export function capturePreWaitZoneContext(zoneSet: ZoneSet): PreWaitZoneContext {
  const state = useViewerStore.getState();
  const pendingIds = new Set(pendingStoredSceneIds());
  const existingStores = new Map<string, PinnedModelStore>();
  for (const [id, model] of state.models) {
    if (pendingIds.has(id)) continue;
    existingStores.set(id, {
      store: model.ifcDataStore ?? null,
      geometryResult: model.geometryResult ?? null,
      idOffset: model.idOffset,
    });
  }
  const existingMutationViews = new Map<string, unknown>();
  for (const [id, view] of state.mutationViews) {
    if (!pendingIds.has(id)) existingMutationViews.set(id, view);
  }
  return {
    hadSet: state.zoneSets.some((s) => s.id === zoneSet.id),
    revision: zoneSetRevision(zoneSet),
    name: zoneSet.name,
    pendingIds,
    existingStores,
    legacyStore: state.ifcDataStore ?? null,
    existingMutationViews,
  };
}

/**
 * Verify that neither `zoneSet` nor any pinned non-pending model store changed
 * while awaiting `storedSceneRead` publication, allowing only `before.pendingIds`
 * to publish. Refuses with `ModelShapesChangedError` otherwise.
 */
export function assertPreWaitZoneContextCurrent(
  zoneSet: ZoneSet,
  before: PreWaitZoneContext,
  requireLiveSet = false,
): ZoneSet {
  const state = useViewerStore.getState();
  const liveSet = state.zoneSets.find((s) => s.id === zoneSet.id);
  const setChanged = requireLiveSet || before.hadSet
    ? !liveSet || liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision
    : Boolean(liveSet && (liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision));
  if (setChanged) {
    throw new ModelShapesChangedError({ id: state.models.keys().next().value ?? '', name: zoneSet.name });
  }
  for (const [id, pinned] of before.existingStores) {
    const afterModel = state.models.get(id);
    if (!afterModel
      || (afterModel.ifcDataStore ?? null) !== pinned.store
      || (afterModel.geometryResult ?? null) !== pinned.geometryResult
      || afterModel.idOffset !== pinned.idOffset) {
      throw new ModelShapesChangedError({ id, name: afterModel?.name ?? zoneSet.name });
    }
  }
  for (const [id, model] of state.models) {
    if (!before.existingStores.has(id) && !before.pendingIds.has(id)) {
      throw new ModelShapesChangedError({ id, name: model.name ?? zoneSet.name });
    }
  }
  if (before.existingStores.size === 0 && state.models.size === 0
    && (before.pendingIds.size === 0 || before.legacyStore !== null)
    && (state.ifcDataStore ?? null) !== before.legacyStore) {
    throw new ModelShapesChangedError({ id: 'legacy', name: zoneSet.name });
  }
  for (const [id, view] of before.existingMutationViews) {
    if (state.mutationViews.get(id) !== view) {
      throw new ModelShapesChangedError({ id, name: state.models.get(id)?.name ?? zoneSet.name });
    }
  }
  for (const id of state.mutationViews.keys()) {
    if (!before.existingMutationViews.has(id) && !before.existingStores.has(id) && !before.pendingIds.has(id)) {
      throw new ModelShapesChangedError({ id, name: state.models.get(id)?.name ?? zoneSet.name });
    }
  }
  return liveSet ?? zoneSet;
}

export interface ZoneInputsSnapshot {
  readonly hadSet: boolean;
  readonly revision: string;
  readonly name: string;
  readonly assignmentSig: string;
  readonly models: ViewerState['models'];
  readonly placementRevision: number;
  readonly geometryContentVersion: number;
  readonly mutationVersion: number;
}

/** Snapshot of zone-set, assignment-content, and model inputs across an async OPFS readback. */
export function captureZoneInputsSnapshot(zoneSet: ZoneSet): ZoneInputsSnapshot {
  const state = useViewerStore.getState();
  return {
    hadSet: state.zoneSets.some((s) => s.id === zoneSet.id),
    revision: zoneSetRevision(zoneSet),
    name: zoneSet.name,
    assignmentSig: zoneAssignmentSignature(state.zoneAssignments, zoneSet.id),
    models: state.models,
    placementRevision: state.modelPlacement.revision,
    geometryContentVersion: state.geometryContentVersion,
    mutationVersion: state.mutationVersion,
  };
}

/** Refuse with `ModelShapesChangedError` if zone-set, assignment content, or model inputs changed since `before`. */
export function assertZoneInputsCurrent(zoneSet: ZoneSet, before: ZoneInputsSnapshot, requireLiveSet = false): ZoneSet {
  const state = useViewerStore.getState();
  assertNoDisplacedStoredModels(state);
  const liveSet = state.zoneSets.find((s) => s.id === zoneSet.id);
  const setChanged = requireLiveSet || before.hadSet
    ? !liveSet || liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision
    : Boolean(liveSet && (liveSet.name !== before.name || zoneSetRevision(liveSet) !== before.revision));
  if (
    setChanged
    || zoneAssignmentSignature(state.zoneAssignments, zoneSet.id) !== before.assignmentSig
    || state.models !== before.models
    || state.modelPlacement.revision !== before.placementRevision
    || state.geometryContentVersion !== before.geometryContentVersion
    || state.mutationVersion !== before.mutationVersion
  ) {
    throw new ModelShapesChangedError({
      id: state.models.keys().next().value ?? before.models.keys().next().value ?? '',
      name: zoneSet.name,
    });
  }
  return liveSet ?? zoneSet;
}

/**
 * Bind and read stored flat meshes for every reopened model owning any element
 * in `globalIds`. Refuses immediately if any loaded reopened model is displaced.
 * Returns `null` when none of the targeted models keep flat meshes in OPFS.
 */
export async function readZoneStoredPieces(
  globalIds: Iterable<number>,
  signal?: AbortSignal,
): Promise<ZoneStoredPieces | null> {
  await awaitZoneSceneReady(undefined, signal);
  const initial = useViewerStore.getState();
  assertNoDisplacedStoredModels(initial);
  const modelIds = zoneModelIdsForElements(initial, globalIds);
  if (modelIds.length === 0) return null;
  const bound = bindStoredModels(modelIds);
  if (!bound) return null;

  const stored = await readStoredModels(bound, () => Boolean(signal?.aborted));
  signal?.throwIfAborted();
  assertBoundInPlace(bound);

  const state = useViewerStore.getState();
  assertNoDisplacedStoredModels(state);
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
  assertNoDisplacedStoredModels(state);
  for (const [modelId, merged] of loaded.flatMeshesByModel) {
    const model = state.models.get(modelId);
    if (model) assertModelShapesComplete(state, model, merged, merged.length, true);
  }
}

/**
 * World-space mesh pieces for one element, combining flat pieces (from pre-read
 * OPFS meshes or resident scene data) with any GPU-instanced occurrences of the
 * same entity so mixed entities never lose their instanced parts.
 */
export function resolveZoneMeshPieces(globalId: number, loaded: ZoneStoredPieces | null): MeshData[] | null {
  const scene = getGlobalRenderer()?.getScene();
  let flat: MeshData[] | undefined;
  if (loaded) {
    const state = useViewerStore.getState();
    const ref = state.resolveGlobalIdFromModels(globalId) ?? resolveEntityRef(globalId);
    flat = ref?.modelId && loaded.flatMeshesByModel.has(ref.modelId)
      ? loaded.piecesByGlobalId.get(globalId)
      : scene?.getMeshDataPieces(globalId);
  } else {
    flat = scene?.getMeshDataPieces(globalId);
  }
  const instanced = scene?.getInstancedMeshDataPieces?.(globalId);
  const hasFlat = Boolean(flat && flat.length > 0);
  const hasInstanced = Boolean(instanced && instanced.length > 0);
  if (hasFlat && hasInstanced) return [...flat!, ...instanced!];
  if (hasFlat) return flat!;
  if (hasInstanced) return instanced!;
  return null;
}
