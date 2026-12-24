/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where data that belongs to one model is written.
 *
 * The caller names the model, as with `appendGeometryBatch` (#4922). The store never takes the
 * active model instead: a file can still be read while another model is active, and its data then
 * replaced that model's (#14847).
 */
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { carryReleasedMesh } from '@/lib/released-mesh-provenance';
import type { FederatedModel } from '../types.js';

type Color = [number, number, number, number];

interface ModelDataState {
  activeModelId: string | null;
  models: Map<string, FederatedModel>;
  ifcDataStore: IfcDataStore | null;
  geometryResult: GeometryResult | null;
}
type ModelData = Partial<Pick<ModelDataState, 'ifcDataStore' | 'geometryResult'>>;

/**
 * The patch that gives `data` to `modelId`: to its record, and to the top-level mirror if it is the
 * active model, as ONE shared object. Every write of the mirror must go through here:
 * `appendGeometryBatch` builds on the record and `pruneMeshesFromGeometry` prunes each shared
 * object once, so a write to the mirror alone would be lost at the next append or model switch.
 *
 * `null` stands for a store without models, where the mirror is all there is. A model that was
 * removed gets nothing, and neither does any other: the result is `null`.
 */
export function modelDataPatch(state: ModelDataState, modelId: string | null, data: ModelData): Partial<ModelDataState> | null {
  const model = modelId === null ? undefined : state.models.get(modelId);
  const isActive = modelId === state.activeModelId;
  if (!model || modelId === null) return isActive ? data : null;
  const models = new Map(state.models);
  models.set(modelId, { ...model, ...data });
  return { models, ...(isActive ? data : {}) };
}

/** The geometry of `modelId`, or `undefined` if the store holds no such model. */
export function modelGeometry(state: ModelDataState, modelId: string | null): GeometryResult | null | undefined {
  const model = modelId === null ? undefined : state.models.get(modelId);
  if (model) return model.geometryResult;
  return modelId === state.activeModelId ? state.geometryResult : undefined;
}

/**
 * The patch that recolours elements in whichever models have them (#14917). A model without any of
 * them keeps its geometry object. `onReplaced` gets each colour that is replaced.
 */
export function recolouredModelsPatch(
  state: ModelDataState,
  colors: ReadonlyMap<number, Color>,
  onReplaced?: (expressId: number, color: Color) => void,
): Pick<ModelDataState, 'models' | 'geometryResult'> {
  let next = state;
  // The active id is listed too: a store without models has its geometry in the mirror alone.
  for (const modelId of new Set([...state.models.keys(), state.activeModelId])) {
    const geometry = modelGeometry(next, modelId);
    if (!geometry?.meshes.some((mesh) => colors.has(mesh.expressId))) continue;
    next = { ...next, ...modelDataPatch(next, modelId, { geometryResult: recolouredGeometry(geometry, colors, onReplaced) }) };
  }
  return { models: next.models, geometryResult: next.geometryResult };
}

/**
 * What is left of the colour backup when a model's geometry `before` is replaced by `after`: the new
 * meshes can use the same ids for other elements, or show them in another colour. Entries of other models stay.
 */
export function backupWithout(
  backup: Map<number, Color> | null,
  before: GeometryResult | null | undefined,
  after: GeometryResult | null,
): Map<number, Color> | null {
  if (!backup || before === after) return backup;
  const kept = new Map(backup);
  for (const geometry of [before, after]) for (const mesh of geometry?.meshes ?? []) kept.delete(mesh.expressId);
  return kept.size > 0 ? kept : null;
}

/** `geometry` with new mesh colours. `onReplaced` gets each colour that is replaced. */
export function recolouredGeometry(
  geometry: GeometryResult,
  colors: ReadonlyMap<number, Color>,
  onReplaced?: (expressId: number, color: Color) => void,
): GeometryResult {
  // A new array, so `useGeometryStreaming` sees the change.
  return { ...geometry, meshes: geometry.meshes.map((mesh) => {
    const color = colors.get(mesh.expressId);
    if (!color) return mesh;
    onReplaced?.(mesh.expressId, mesh.color);
    return carryReleasedMesh(mesh, { ...mesh, color });
  }) };
}
