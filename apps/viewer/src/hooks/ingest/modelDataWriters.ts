/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The store writes of ONE load, bound to the model it loads (#14847).
 *
 * A load keeps writing while other models are opened, activated and closed. Bound once at its
 * start, no step of it can reach the model that happens to be active.
 */
import type { IfcDataStore } from '@ifc-lite/parser';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';

export interface ModelDataWriters {
  setIfcDataStore(dataStore: IfcDataStore | null): void;
  setGeometryResult(geometryResult: GeometryResult | null): void;
  updateMeshColors(updates: Map<number, [number, number, number, number]>): void;
  updateCoordinateInfo(coordinateInfo: CoordinateInfo): void;
}

export function modelDataWriters(modelId: string): ModelDataWriters {
  const store = useViewerStore.getState;
  return {
    setIfcDataStore: (dataStore) => store().setIfcDataStore(modelId, dataStore),
    setGeometryResult: (geometryResult) => store().setGeometryResult(modelId, geometryResult),
    updateMeshColors: (updates) => store().updateMeshColors(modelId, updates),
    updateCoordinateInfo: (coordinateInfo) => store().updateCoordinateInfo(modelId, coordinateInfo),
  };
}

/** What the store holds for `modelId`: nothing once the model is gone, whatever is active by then. */
export function loadedModelData(modelId: string): { ifcDataStore: IfcDataStore | null; geometryResult: GeometryResult | null } {
  const model = useViewerStore.getState().models.get(modelId);
  return { ifcDataStore: model?.ifcDataStore ?? null, geometryResult: model?.geometryResult ?? null };
}
