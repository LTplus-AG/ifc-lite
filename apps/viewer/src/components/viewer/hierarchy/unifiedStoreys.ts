/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnum, isSpaceLikeSpatialType, isStoreyLikeSpatialType, type SpatialNode } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { effectiveSpatialMembersReader } from '@/lib/effective-spatial-members';
import { entityOwnership } from '@/utils/entity-ownership';
import { createStoreyDisplayElevationResolver } from '@/lib/geo/storey-elevation';
import type { GeorefMutationDataLike } from '@/lib/geo/effective-georef';
import { activeTreeView, overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import { effectiveSpatialProject, liveStoreyRows } from './effectiveStoreyNodes.js';
import { mergeObjectCounts, summarizeObjects } from './objectCountSummary';
import { elementRowType, makeShapeTest } from './elementSubtree';
import { createTreeGlobalIdResolver } from './productTree';
import { directSpatialElements, indexSpatialNodes } from './spatialElements';
import { DEFAULT_HIERARCHY_SORT, type HierarchySortMode, type NodeType, type StoreyData, type UnifiedStorey } from './types';

/** Per-model georef edits, keyed like the store's `georefMutations`. */
export type GeorefMutationsByModel = ReadonlyMap<string, GeorefMutationDataLike>;

/** Absolute storey elevation for a badge, given the relative one (#4843). */
export type StoreyDisplayElevation = (storeyId: number, relativeElevationMeters: number) => number;

/** The badge value source for one model (`__legacy__` in single-store mode, matching Inspector). */
export function storeyDisplayElevationFor(
  modelId: string,
  dataStore: IfcDataStore,
  model: FederatedModel | undefined,
  georefMutations: GeorefMutationsByModel | undefined,
): StoreyDisplayElevation {
  const mutationKey = modelId === 'legacy' ? '__legacy__' : modelId;
  return createStoreyDisplayElevationResolver(dataStore, model?.geometryResult?.coordinateInfo, georefMutations?.get(mutationKey));
}

const DISPLAY_ELEVATION_AGREEMENT_M = 0.005;

/** Bucket relative elevations by the nearest half metre, independently of the display datum. */
export function elevationKey(elevation: number): string {
  return (Math.round(elevation * 2) / 2).toFixed(2);
}

/** "Level" rows the browser sorts: building storeys plus their IFC4.3 facility-part equivalents. */
export function isLevelLikeSpatialType(type: IfcTypeEnum): boolean {
  return (
    isStoreyLikeSpatialType(type)
    || type === IfcTypeEnum.IfcFacilityPart || type === IfcTypeEnum.IfcBridgePart
    || type === IfcTypeEnum.IfcRoadPart || type === IfcTypeEnum.IfcRailwayPart
    || type === IfcTypeEnum.IfcMarinePart || type === IfcTypeEnum.IfcFacilityPartCommon
  );
}

const storeyNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Order two storey-like entries (unified storeys or spatial nodes) by browser sort mode (#1296). */
export function compareStoreyEntries(
  a: { name: string; elevation?: number },
  b: { name: string; elevation?: number },
  mode: HierarchySortMode,
): number {
  switch (mode) {
    case 'elevation-asc': return (a.elevation ?? 0) - (b.elevation ?? 0);
    case 'name-asc': return storeyNameCollator.compare(a.name, b.name);
    case 'name-desc': return storeyNameCollator.compare(b.name, a.name);
    case 'elevation-desc':
    default: return (b.elevation ?? 0) - (a.elevation ?? 0);
  }
}

const NODE_TYPE_MAP: Partial<Record<IfcTypeEnum, NodeType>> = {
  [IfcTypeEnum.IfcProject]: 'IfcProject', [IfcTypeEnum.IfcSite]: 'IfcSite', [IfcTypeEnum.IfcBuilding]: 'IfcBuilding',
  [IfcTypeEnum.IfcFacility]: 'IfcFacility', [IfcTypeEnum.IfcBridge]: 'IfcBridge', [IfcTypeEnum.IfcRoad]: 'IfcRoad',
  [IfcTypeEnum.IfcRailway]: 'IfcRailway', [IfcTypeEnum.IfcMarineFacility]: 'IfcMarineFacility',
  [IfcTypeEnum.IfcBuildingStorey]: 'IfcBuildingStorey', [IfcTypeEnum.IfcFacilityPart]: 'IfcFacilityPart',
  [IfcTypeEnum.IfcBridgePart]: 'IfcBridgePart', [IfcTypeEnum.IfcRoadPart]: 'IfcRoadPart',
  [IfcTypeEnum.IfcRailwayPart]: 'IfcRailwayPart', [IfcTypeEnum.IfcMarinePart]: 'IfcMarinePart',
  [IfcTypeEnum.IfcFacilityPartCommon]: 'IfcFacilityPartCommon',
  [IfcTypeEnum.IfcSpace]: 'IfcSpace', [IfcTypeEnum.IfcSpatialZone]: 'IfcSpatialZone',
};

/** Convert IfcTypeEnum to NodeType string. */
export function getNodeType(ifcType: IfcTypeEnum): NodeType {
  return NODE_TYPE_MAP[ifcType] ?? 'element';
}

/** Build unified storey data for multi-model mode. */
export function buildUnifiedStoreys(
  models: Map<string, FederatedModel>,
  sortMode: HierarchySortMode = DEFAULT_HIERARCHY_SORT,
  geometricIds?: ReadonlySet<number>,
  geometryReadyModelIds?: ReadonlySet<string>,
  georefMutations?: GeorefMutationsByModel,
  overlay?: TreeOverlay,
): UnifiedStorey[] {
  if (models.size <= 1) return [];
  const storeysByElevation = new Map<string, UnifiedStorey>();

  for (const [modelId, model] of models) {
    const dataStore = model.ifcDataStore;
    if (!dataStore?.spatialHierarchy) continue;

    const hierarchy = dataStore.spatialHierarchy;
    const view = activeTreeView(overlayViewFor(overlay, modelId));
    const project = effectiveSpatialProject(dataStore, view);
    const spatialNodes = project ? indexSpatialNodes(project) : new Map<number, SpatialNode>();
    const membersOf = effectiveSpatialMembersReader(dataStore, view);
    const descendantSpaceCache = new Map<number, Set<number>>();
    const displayElevationOf = storeyDisplayElevationFor(modelId, dataStore, model, georefMutations);
    const hasShape = makeShapeTest(dataStore, view, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId));
    const owns = entityOwnership(dataStore, view);

    for (const { storeyId, elements, name, elevation } of liveStoreyRows(dataStore, view, hierarchy, project, spatialNodes)) {
      const key = elevationKey(elevation);
      const storeyNode = spatialNodes.get(storeyId);
      const directElements = storeyNode
        ? directSpatialElements(storeyNode, dataStore, 'IfcBuildingStorey', descendantSpaceCache, view, membersOf)
        : (elements as number[]).filter(owns);
      const spacesNotCounted = storeyNode
        ? (storeyNode.children ?? []).filter((child) => isSpaceLikeSpatialType(child.type)).length
        : 0;

      const storeyData: StoreyData = {
        modelId, storeyId, name, elevation,
        displayElevation: displayElevationOf(storeyId, elevation),
        elements: directElements,
        objects: summarizeObjects(
          directElements,
          (id) => elementRowType(dataStore, view, id),
          hasShape,
          spacesNotCounted,
        ),
      };

      const unified = storeysByElevation.get(key);
      if (unified) {
        unified.storeys.push(storeyData);
        unified.totalElements += directElements.length;
        unified.objects = mergeObjectCounts(unified.objects, storeyData.objects);
        if (name.length < unified.name.length) unified.name = name;
        if (
          unified.displayElevation !== undefined
          && Math.abs(unified.displayElevation - storeyData.displayElevation) > DISPLAY_ELEVATION_AGREEMENT_M
        ) {
          unified.displayElevation = undefined;
        }
      } else {
        storeysByElevation.set(key, {
          key, name, elevation, displayElevation: storeyData.displayElevation,
          storeys: [storeyData], totalElements: directElements.length, objects: storeyData.objects,
        });
      }
    }
  }

  return Array.from(storeysByElevation.values()).sort((a, b) => compareStoreyEntries(a, b, sortMode));
}

/** Get all element IDs for a unified storey (as global IDs) - single allocation. */
export function getUnifiedStoreyElements(
  unifiedStorey: UnifiedStorey,
  models: Map<string, FederatedModel>,
): number[] {
  const totalLength = unifiedStorey.storeys.reduce((sum, s) => sum + s.elements.length, 0);
  const allElements = new Array<number>(totalLength);
  let idx = 0;
  for (const storey of unifiedStorey.storeys) {
    const toGlobal = createTreeGlobalIdResolver(storey.modelId, models);
    for (let i = 0; i < storey.elements.length; i++) {
      allElements[idx++] = toGlobal(storey.elements[i]);
    }
  }
  return allElements;
}
