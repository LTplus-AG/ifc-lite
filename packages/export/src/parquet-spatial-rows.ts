/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import { IfcTypeEnum, isSpatialStructureTypeName } from '@ifc-lite/data';
import type { EffectiveEntityIndex } from './effective-index.js';
import type { parquetRelationshipRows } from './parquet-relationship-rows.js';

type RelationshipRows = ReturnType<typeof parquetRelationshipRows>;

export interface SpatialRow {
  ElementId: number;
  StoreyId: number;
  BuildingId: number;
  SiteId: number;
  SpaceId: number;
}

/** Resolve the spatial table from the same live relationship edges exported to BOS. */
export function parquetSpatialRows(
  relationships: RelationshipRows,
  effective: EffectiveEntityIndex,
): SpatialRow[] {
  const parentOf = new Map<number, number>();
  const containerOf = new Map<number, number>();
  const wholeOf = new Map<number, number>();
  for (let i = 0; i < relationships.RelId.length; i++) {
    const source = relationships.SourceId[i]!;
    const target = relationships.TargetId[i]!;
    if (relationships.RelType[i] === 'IfcRelAggregates') {
      parentOf.set(target, source);
      if (!wholeOf.has(target)) wholeOf.set(target, source);
    }
    if (relationships.RelType[i] === 'IfcRelContainedInSpatialStructure') containerOf.set(target, source);
  }

  // An element a container aggregates directly is its member too, unless
  // something contains it: the rule of the parsed hierarchy (#14614).
  const isSpatial = (id: number) => isSpatialStructureTypeName(normalizeIfcTypeName(effective.typeOf(id) ?? ''));
  for (const [id, whole] of wholeOf) {
    if (!containerOf.has(id) && isSpatial(whole) && !isSpatial(id)) containerOf.set(id, whole);
  }

  const rows: SpatialRow[] = [];
  for (const [elementId, containerId] of containerOf) {
    if (!effective.has(elementId)) continue;
    let storeyId = -1;
    let buildingId = -1;
    let siteId = -1;
    let spaceId = -1;
    let current: number | undefined = containerId;
    const seen = new Set<number>();
    // File-supplied aggregation can cycle. Iteration and the visited set
    // bound the walk without rejecting legitimate deep spatial hierarchies.
    while (current !== undefined && !seen.has(current) && effective.has(current)) {
      seen.add(current);
      switch (effective.typeOf(current)) {
        case 'IFCSPACE': if (spaceId < 0) spaceId = current; break;
        case 'IFCBUILDINGSTOREY': if (storeyId < 0) storeyId = current; break;
        case 'IFCBUILDING': if (buildingId < 0) buildingId = current; break;
        case 'IFCSITE': if (siteId < 0) siteId = current; break;
      }
      current = parentOf.get(current);
    }
    if (storeyId < 0) continue;
    rows.push({ ElementId: elementId, StoreyId: storeyId, BuildingId: buildingId, SiteId: siteId, SpaceId: spaceId });
  }
  rows.sort((a, b) => a.ElementId - b.ElementId);
  return rows;
}

/** Resolve the spatial table directly from a parsed `IfcDataStore` hierarchy when no overlay is supplied. */
export function parquetSourceSpatialRows(
  spatialHierarchy: NonNullable<IfcDataStore['spatialHierarchy']>,
): SpatialRow[] {
  const rows: SpatialRow[] = [];

  // Build lookup maps for fast parent access
  const storeyToBuilding = new Map<number, number>();
  const buildingToSite = new Map<number, number>();

  // Traverse hierarchy to build parent maps
  const traverse = (node: typeof spatialHierarchy.project, parentBuilding?: number, parentSite?: number): void => {
    if (node.type === IfcTypeEnum.IfcBuilding) {
      parentBuilding = node.expressId;
      if (parentSite !== undefined) {
        buildingToSite.set(node.expressId, parentSite);
      }
    } else if (node.type === IfcTypeEnum.IfcSite) {
      parentSite = node.expressId;
    } else if (node.type === IfcTypeEnum.IfcBuildingStorey) {
      if (parentBuilding !== undefined) {
        storeyToBuilding.set(node.expressId, parentBuilding);
      }
    }

    for (const child of node.children) {
      traverse(child, parentBuilding, parentSite);
    }
  };

  traverse(spatialHierarchy.project);

  // @raw-entity-enumeration-ok source-only branch: a supplied mutationView takes the effective relationship-row path above
  for (const [storeyId, elementIds] of spatialHierarchy.byStorey) {
    const buildingId = storeyToBuilding.get(storeyId) ?? -1;
    const siteId = buildingId >= 0 ? (buildingToSite.get(buildingId) ?? -1) : -1;

    for (const elementId of elementIds) {
      // Check if element is in a space by iterating bySpace
      let spaceId = -1;
      // @raw-entity-enumeration-ok source-only branch: live sessions return before this parsed hierarchy walk
      for (const [sid, spaceElementIds] of spatialHierarchy.bySpace) {
        if (spaceElementIds.includes(elementId)) {
          spaceId = sid;
          break;
        }
      }

      rows.push({
        ElementId: elementId,
        StoreyId: storeyId,
        BuildingId: buildingId,
        SiteId: siteId,
        SpaceId: spaceId,
      });
    }
  }

  return rows;
}
