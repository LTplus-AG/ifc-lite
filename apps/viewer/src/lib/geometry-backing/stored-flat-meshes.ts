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
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';
import { instancedPartMissing } from '@/store/instancedShardQueue';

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
 * Refuse a model of which the caller holds only some shapes. `hasShape` answers for a global id.
 * A lost instanced part is known for any load; the element list is checked for a reopened model,
 * whose stored copy records every element it draws.
 */
export function assertModelShapesComplete(
  state: Pick<ViewerState, 'getMutationView' | 'resolveGlobalIdInModel'>, model: Model, hasShape: (globalId: number) => boolean,
): void {
  if (instancedPartMissing(model.id)) throw new ModelShapesUnreadableError(model);
  const { ifcDataStore: store, geometryResult } = model;
  if (!store || !geometryResult || !getOpfsAnalysisBacking(store)) return;
  const edits = state.getMutationView(model.id);
  for (const id of sharedMeshedIds(geometryResult)) {
    if (hasShape(id) || edits?.isDeleted(state.resolveGlobalIdInModel(model.id, id)?.expressId ?? id)) continue;
    throw new ModelShapesUnreadableError(model, new Error(`Element ${id} is drawn but has no readable shape`));
  }
}
