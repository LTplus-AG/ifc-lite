/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The flat meshes of a model reopened from the browser's stored copy (#14760).
 *
 * Such a model is drawn straight from its stored graphics data, so
 * `geometryResult.meshes` is empty ON PURPOSE: it does not mean "no geometry".
 * The meshes stay in the stored copy until a tool asks for them. A tool that
 * reads only `geometryResult.meshes` sees the GPU-instanced shapes alone (or
 * nothing) and reports a wrong result, so read and merge them here, and check
 * the outcome with {@link assertModelShapesComplete} before trusting it.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { resolve as t } from '@/i18n/registry';
import { isSeededSnapshot, sharedMeshedIds } from '@/lib/object-count';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import { instancedPartMissing, storedOccurrenceOwners } from '@/store/instancedShardQueue';

type Model = Pick<FederatedModel, 'id' | 'name' | 'ifcDataStore' | 'geometryResult'>;

/** Shapes the model has could not be read. The message is for the user and names the model: never send it to telemetry. */
export class ModelShapesUnreadableError extends Error {
  constructor(model: Pick<Model, 'name'>, cause?: unknown) {
    super(t('modelLoad.shapesUnreadable', { model: model.name }), { cause });
    this.name = 'ModelShapesUnreadableError';
  }
}

/** Whether the model's flat meshes stay in its stored copy, so a reader has to wait for {@link readStoredFlatMeshes}. */
export function keepsFlatMeshesStored({ ifcDataStore: store, geometryResult }: Model): boolean {
  return Boolean(geometryResult && ((store && getOpfsAnalysisBacking(store)) || isSeededSnapshot(geometryResult)));
}

/** The model's stored flat meshes, in its local ids; null when it keeps its meshes in memory. Throws rather than return a part of them. */
export async function readStoredFlatMeshes(model: Model): Promise<MeshData[] | null> {
  const { ifcDataStore: store, geometryResult } = model;
  const backing = store ? getOpfsAnalysisBacking(store) : undefined;
  if (!backing) {
    if (geometryResult && isSeededSnapshot(geometryResult)) throw new ModelShapesUnreadableError(model);
    return null;
  }
  let meshes: MeshData[];
  try {
    meshes = await backing.readMeshes();
  } catch (error) {
    throw new ModelShapesUnreadableError(model, error);
  }
  const read = new Set(meshes.map((mesh) => mesh.expressId));
  for (const { expressId } of backing.flatEvidence) {
    if (!read.has(expressId)) throw new ModelShapesUnreadableError(model, new Error(`Stored element ${expressId} has no mesh`));
  }
  return meshes;
}

/**
 * `stored` and the meshes in memory as one list in global ids. A re-mesh publishes all pieces
 * of an entity at once, so resident meshes replace that entity's stored ones as a group.
 */
export function mergeStoredFlatMeshes(
  state: Pick<ViewerState, 'toGlobalId' | 'getMutationView'>, modelId: string,
  stored: readonly MeshData[], resident: readonly MeshData[],
): MeshData[] {
  const edited = new Set(resident.map((mesh) => mesh.expressId));
  const edits = state.getMutationView(modelId);
  const merged: MeshData[] = [];
  for (const mesh of stored) {
    const globalId = state.toGlobalId(modelId, mesh.expressId);
    if (edited.has(globalId) || edits?.isDeleted(mesh.expressId)) continue;
    merged.push(mesh.expressId === globalId ? mesh : { ...mesh, expressId: globalId });
  }
  for (const mesh of resident) merged.push(mesh);
  return merged;
}

/**
 * Whether the scene has a readable instanced occurrence of a global id that belongs to `modelId`. A suppressed one
 * (an appearance preview draws its replacement) does not count: no reader takes it.
 */
function sceneInstancesOf(state: Pick<ViewerState, 'models'>, modelId: string): (globalId: number) => boolean {
  const scene = getGlobalRenderer()?.getScene();
  const snapshot = typeof scene?.getInstancedClashSnapshot === 'function' ? scene.getInstancedClashSnapshot() : null;
  if (!snapshot) return () => false;
  const owner = modelIndices(state.models).get(modelId);
  return (id) => !snapshot.isSuppressed(id) && (snapshot.entityMap.get(id)?.some(({ templateIndex }) => {
    const template = snapshot.templates[templateIndex];
    return template && (owner === undefined || (template.modelIndex ?? (state.models.size <= 1 ? 0 : undefined)) === owner);
  }) ?? false);
}

/**
 * Refuse a model of which the caller holds only some shapes. `meshes` are the ones it read: the first `flatCount`
 * are flat, any after them materialized occurrences; a caller may instead read occurrences from the scene itself.
 *
 * A lost instanced part is known for any load. A reopened model is checked against its stored copy, flat and
 * instanced shapes each on their own: an element can have both, and one kind must not stand in for the other.
 * (Its stored flat elements are checked where they are read.) An element meshed again since is whole in memory.
 */
export function assertModelShapesComplete(
  state: Pick<ViewerState, 'models' | 'getMutationView' | 'resolveGlobalIdInModel' | 'toGlobalId'>, model: Model,
  meshes: readonly Pick<MeshData, 'expressId'>[], flatCount: number,
): void {
  if (instancedPartMissing(model.id)) throw new ModelShapesUnreadableError(model);
  const { ifcDataStore: store, geometryResult } = model;
  if (!store || !geometryResult || !getOpfsAnalysisBacking(store)) return;
  const idOf = (mesh: Pick<MeshData, 'expressId'>) => mesh.expressId;
  const flat = new Set(meshes.slice(0, flatCount).map(idOf)), materialized = new Set(meshes.slice(flatCount).map(idOf));
  const inScene = sceneInstancesOf(state, model.id), remeshed = new Set(geometryResult.meshes.map(idOf));
  const instanced = (id: number) => materialized.has(id) || inScene(id);
  const edits = state.getMutationView(model.id);
  const missing = (id: number, what: string) => {
    if (edits?.isDeleted(state.resolveGlobalIdInModel(model.id, id)?.expressId ?? id)) return;
    throw new ModelShapesUnreadableError(model, new Error(`Element ${id} is drawn but has no readable ${what}`));
  };
  for (const id of sharedMeshedIds(geometryResult)) if (!flat.has(id) && !instanced(id)) missing(id, 'shape');
  for (const stored of storedOccurrenceOwners(model.id)) {
    const id = state.toGlobalId(model.id, stored);
    if (!instanced(id) && !remeshed.has(id)) missing(id, 'instanced shape');
  }
}
