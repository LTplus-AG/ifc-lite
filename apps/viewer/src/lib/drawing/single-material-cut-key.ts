/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plan cut's join key for elements made of ONE material (#1891 follow-up).
 *
 * `sameMaterialCutKey` joins touching cuts by `DrawingPolygon.materialId`, which the geometry
 * carries only for the layers of a layer set of two or more layers. A wall associated with a
 * plain `IfcMaterial` (or a one-layer set) has none, so two such walls of one material kept a
 * line across their joint while layered walls joined. This resolves the element's own material
 * from its model, occurrence first and then its type, the order every material reader uses, and
 * keys on it in the same `kind|modelIndex|id` shape.
 *
 * An element with more than one material (a list, a constituent or profile set of several
 * materials, or several associations) gets no key and never joins.
 */

import { collectMaterialLeaves, resolveAllMaterialDefIds, type IfcDataStore } from '@ifc-lite/parser';
import { sameMaterialCutKey, type DrawingPolygon } from '@ifc-lite/drawing-2d';
import { toGlobalIdFromModels } from '@/store/globalId';

interface CutKeyModels {
  models: ReadonlyMap<string, { ifcDataStore?: unknown; idOffset?: number }>;
  resolveGlobalIdFromModels: (globalId: number) => { modelId: string; expressId: number } | null;
}

/** The one material, in the renderer's id space, of the element `globalId`, or null. */
function soleMaterial(state: CutKeyModels, legacyStore: IfcDataStore | null, globalId: number): number | null {
  let store: IfcDataStore | null | undefined;
  let modelId = '__legacy__';
  let expressId = globalId;
  if (state.models.size === 0) store = legacyStore;
  else {
    const owner = state.resolveGlobalIdFromModels(globalId);
    if (!owner) return null;
    modelId = owner.modelId;
    expressId = owner.expressId;
    store = state.models.get(modelId)?.ifcDataStore as IfcDataStore | undefined;
  }
  if (!store) return null;
  const definitions = resolveAllMaterialDefIds(store, expressId);
  if (definitions.length !== 1) return null;
  const leaves = collectMaterialLeaves(store, definitions[0]);
  return leaves.length === 1 ? toGlobalIdFromModels(state.models, modelId, leaves[0].id) : null;
}

/**
 * A `likeCuts` key like `sameMaterialCutKey`, which also joins elements whose single material the
 * geometry did not carry. Resolves once per element: a plan holds many polygons per element.
 */
export function singleMaterialCutKey(state: CutKeyModels, legacyStore: IfcDataStore | null): (polygon: DrawingPolygon) => string | null {
  const resolved = new Map<number, number | null>();
  return (polygon) => {
    if (polygon.materialId !== undefined) return sameMaterialCutKey(polygon);
    let material = resolved.get(polygon.entityId);
    if (material === undefined) {
      material = soleMaterial(state, legacyStore, polygon.entityId);
      resolved.set(polygon.entityId, material);
    }
    return material === null ? null : sameMaterialCutKey({ ...polygon, materialId: material });
  };
}
