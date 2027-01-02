/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveViewHiddenEntities, type StructuralVisibilityState } from './structural-view';
import { isEntityVisible } from '@ifc-lite/renderer/core';
import type { MeshData, PointCloudAsset } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { hasCompleteOpfsFlatEvidence, opfsFlatOwnerIds } from '@/services/opfs-cache/opfs-analysis-backing';
import { collectIfcBuildingStoreyElementsWithIfcSpace, selectedStoreyLocalId, spatialSubtreeRelationships } from '@/store/basketVisibleSet.refs';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';

/** The renderer's intersection of selected storeys, class filter and isolation. */
export type VisibilityIsolationState = Pick<ViewerState,
  'models' | 'mutationViews' | 'ifcDataStore' | 'selectedStoreys' | 'classFilter' | 'isolatedEntities' | 'resolveGlobalIdFromModels'>;

export function computeVisibilityIsolation(state: VisibilityIsolationState): Set<number> | null {
  const { models, ifcDataStore, selectedStoreys, classFilter, isolatedEntities } = state;
  let storeyIsolation: Set<number> | null = null;
  if (selectedStoreys.size > 0) {
    const ids = new Set<number>();
    let resolvedStorey = false;
    for (const [modelId, model] of models) {
      const hierarchy = model.ifcDataStore?.spatialHierarchy;
      if (!hierarchy) continue;
      const relationships = spatialSubtreeRelationships(model.ifcDataStore, state.mutationViews.get(modelId));
      for (const storeyId of selectedStoreys) {
        const localId = selectedStoreyLocalId(state, modelId, storeyId);
        if (localId === null) continue;
        const elements = collectIfcBuildingStoreyElementsWithIfcSpace(hierarchy, localId, relationships);
        if (!elements) continue;
        resolvedStorey = true;
        for (const id of elements) ids.add(toGlobalIdFromModels(models, modelId, id));
      }
    }
    if (models.size === 0 && ifcDataStore?.spatialHierarchy) {
      const hierarchy = ifcDataStore.spatialHierarchy;
      const relationships = spatialSubtreeRelationships(ifcDataStore, getLegacySourceMutationView(state));
      for (const storeyId of selectedStoreys) {
        const elements = collectIfcBuildingStoreyElementsWithIfcSpace(hierarchy, storeyId, relationships);
        if (!elements) continue;
        resolvedStorey = true;
        for (const id of elements) ids.add(id);
      }
    }
    // Moving the last element out of a selected storey must not clear isolation.
    if (resolvedStorey) storeyIsolation = ids;
  }

  const filters = [storeyIsolation, classFilter?.ids ?? null, isolatedEntities]
    .filter((ids): ids is Set<number> => ids !== null);
  if (filters.length === 0) return null;
  if (filters.length === 1) return filters[0];
  filters.sort((a, b) => a.size - b.size);
  const intersection = new Set<number>();
  for (const id of filters[0]) {
    if (filters.every((set) => set.has(id))) intersection.add(id);
  }
  return intersection;
}

export interface EffectiveGeometry {
  /** Already filtered for model, type toggle and Model/Types view mode. */
  meshes: ReadonlyArray<Pick<MeshData, 'expressId' | 'entityIds'>> | null;
  /** Point scans are drawn independently of mesh hide/isolate channels. */
  pointClouds: ReadonlyArray<Pick<PointCloudAsset, 'chunk'>>;
  isolatedIds: ReadonlySet<number> | null;
  /** Shards with no retained entity inventory cannot prove an empty view. */
  hasUnenumeratedInstances?: boolean;
}

/** True only when loaded geometry exists and the effective drawable set is empty. */
export type VisibleResultState = StructuralVisibilityState & Pick<ViewerState, 'geometryResult'>;

export function isVisibleResultEmpty(state: VisibleResultState, geometry: EffectiveGeometry): boolean {
  if (state.models.size === 0) return false;
  const sources = [...state.models.values()].map((model) =>
    model.geometryResult ?? (state.models.size === 1 ? state.geometryResult : null));
  const hasSource = sources.some((source) => source && (
    source.meshes.length > 0 || source.pointClouds?.some((asset) => asset.chunk.pointCount > 0)
    || (source.instancedGeometryHashes?.size ?? 0) > 0 || source.totalTriangles > 0
  ));
  if (!hasSource) return false;
  if (geometry.pointClouds.some((asset) => asset.chunk.pointCount > 0)) return false;
  const hidden = resolveViewHiddenEntities(state);
  const isolated = geometry.isolatedIds;
  for (const mesh of geometry.meshes ?? []) {
    if (mesh.entityIds?.length) {
      for (const id of mesh.entityIds) if (isEntityVisible(id, hidden, isolated)) return false;
    } else if (isEntityVisible(mesh.expressId, hidden, isolated)) {
      return false;
    }
  }
  // Instanced occurrences leave the flat mesh list once uploaded. Their hash
  // keys keep an entity-level signal where hashing is enabled. If a visible
  // model has unenumerated instance geometry, avoid a false blank notice.
  for (const model of state.models.values()) {
    if (!model.visible) continue;
    const source = model.geometryResult ?? (state.models.size === 1 ? state.geometryResult : null);
    if (!source) continue;
    for (const id of source.instancedGeometryHashes?.keys() ?? []) {
      if (isEntityVisible(id, hidden, isolated)) return false;
    }
    // The flat shapes of a reopened model are in its stored copy, which lists their owners: no need to guess below.
    if (model.ifcDataStore) {
      for (const id of opfsFlatOwnerIds(model.ifcDataStore)) {
        if (isEntityVisible(toGlobalIdFromModels(state.models, model.id, id), hidden, isolated)) return false;
      }
      if (hasCompleteOpfsFlatEvidence(model.ifcDataStore)) continue;
    }
    if (source.totalTriangles > 0 && source.meshes.length === 0
      && !source.instancedGeometryHashes?.size && isolated?.size !== 0) return false;
  }
  if (geometry.hasUnenumeratedInstances && isolated?.size !== 0) return false;
  return true;
}
