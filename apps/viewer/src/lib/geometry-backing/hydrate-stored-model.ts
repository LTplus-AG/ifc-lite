/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Promote a reopened model's OPFS-stored flat meshes into live store geometry
 * before geometry editing (re-meshing or appearance editing) mutates individual
 * entities (#14770).
 *
 * A direct-snapshot reopen draws flat shapes from immutable GPU snapshot
 * buffers and keeps `geometryResult.meshes` empty. Editing or replacing a
 * single entity cannot drop it out of those snapshot buffers without either
 * leaving its old geometry drawn behind the replacement or wiping every sibling
 * element on rebuild. Reading the stored flat meshes once through the canonical
 * PR #14831 reader (`readStoredFlatMeshes` + `mergeStoredFlatMeshes`) and
 * clearing the direct snapshot's flat batches (while keeping GPU-instanced
 * templates and the camera intact) puts the model back on the ordinary resident
 * edit path.
 */

import type { GeometryResult } from '@ifc-lite/geometry';
import { meshTriangleCount, meshVertexCount } from '@ifc-lite/geometry/compact';
import type { IfcDataStore } from '@ifc-lite/parser';
import { clearDirectSnapshotOwner } from '@/components/viewer/sceneSnapshotOwnership';
import { clearOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import {
  assertBoundInPlace,
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  readStoredFlatMeshes,
} from './stored-flat-meshes';

const inFlight = new WeakMap<IfcDataStore, Promise<boolean>>();
const hydratedStores = new WeakSet<IfcDataStore>();

/** Whether this loaded store was hydrated from its OPFS copy in this session. */
export function wasHydratedFromStored(store: IfcDataStore | null | undefined): boolean {
  return Boolean(store && hydratedStores.has(store));
}

async function hydrateNow(modelId: string): Promise<boolean> {
  const initial = useViewerStore.getState();
  const model = initial.models.get(modelId);
  const store = model?.ifcDataStore;
  if (!model || !store || !model.geometryResult || !keepsFlatMeshesStored(model)) return false;

  // Edits may already be in the mutation view before remesh starts, so ignore
  // shapeEdits here while still checking model identity, placement, and displacement.
  const bound = bindStoredModels([modelId], true);
  assertBoundInPlace(bound);
  const stored = await readStoredFlatMeshes(model);
  assertBoundInPlace(bound);
  if (!stored) return false;

  const state = useViewerStore.getState();
  const current = state.models.get(modelId);
  if (!current || current.ifcDataStore !== store || !current.geometryResult) {
    throw new ModelShapesChangedError(model);
  }
  const merged = mergeStoredFlatMeshes(state, modelId, stored, current.geometryResult.meshes);
  let totalTriangles = 0;
  let totalVertices = 0;
  for (let i = 0; i < merged.length; i++) {
    totalTriangles += meshTriangleCount(merged[i]);
    totalVertices += meshVertexCount(merged[i]);
  }
  const nextGeometry: GeometryResult = {
    ...current.geometryResult,
    meshes: merged,
    totalTriangles,
    totalVertices,
  };

  clearOpfsAnalysisBacking(store);
  hydratedStores.add(store);
  clearDirectSnapshotOwner({ modelId, keepInstanced: true, preserveCamera: true });

  const nextModels = new Map(state.models);
  nextModels.set(modelId, { ...current, geometryResult: nextGeometry });
  const mirrorsActive = state.activeModelId === modelId
    || (state.models.size === 1 && state.geometryResult === current.geometryResult);
  useViewerStore.setState({
    models: nextModels,
    ...(mirrorsActive ? { geometryResult: nextGeometry } : {}),
    geometryUpdateTick: state.geometryUpdateTick + 1,
    geometryContentVersion: state.geometryContentVersion + 1,
  });
  return true;
}

/**
 * Hydrate a reopened model's stored flat meshes into `geometryResult.meshes`.
 * Returns `true` if hydration ran, `false` if the model was already resident.
 * Throws `ModelShapesUnreadableError` / `ModelShapesChangedError` if the stored
 * shapes cannot be read, are displaced, or the model changed while reading.
 */
export function hydrateStoredModelMeshes(modelId: string): Promise<boolean> {
  const model = useViewerStore.getState().models.get(modelId);
  const store = model?.ifcDataStore;
  if (!model || !store || !keepsFlatMeshesStored(model)) return Promise.resolve(false);
  const existing = inFlight.get(store);
  if (existing) return existing;
  const run = hydrateNow(modelId);
  inFlight.set(store, run);
  const forget = () => { if (inFlight.get(store) === run) inFlight.delete(store); };
  void run.then(forget, forget);
  return run;
}
