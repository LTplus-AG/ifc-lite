/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveSpatialEdges, normalizeIfcTypeName, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import {
  IfcTypeEnum, IfcTypeEnumFromString, isSpaceLikeSpatialType, isSpatialStructureType, isStoreyLikeSpatialType, spatialRoots, type SpatialNode,
} from '@ifc-lite/data';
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

/** The nearest container of each kind, from one container up; -1 for none. */
type Place = Omit<SpatialRow, 'ElementId'>;
const NOWHERE: Place = { StoreyId: -1, BuildingId: -1, SiteId: -1, SpaceId: -1 };

/** The place of a container of this class below `parent`. */
function placeBelow(parent: Place, expressId: number, type: IfcTypeEnum): Place {
  if (isSpaceLikeSpatialType(type)) return { ...parent, SpaceId: expressId };
  if (isStoreyLikeSpatialType(type)) return { ...parent, StoreyId: expressId };
  if (type === IfcTypeEnum.IfcBuilding) return { ...parent, BuildingId: expressId };
  return type === IfcTypeEnum.IfcSite ? { ...parent, SiteId: expressId } : parent;
}

/**
 * The rows of one element, from the containers that hold it. Each storey among
 * them gives a row, with the room that holds the element as well. An element
 * held by rooms alone is on their storey (the lowest id, if several).
 */
function rowsOf(ElementId: number, holders: ReadonlyArray<readonly [containerId: number, place: Place]>): SpatialRow[] {
  const storeys = holders.filter(([id, place]) => place.StoreyId === id);
  const rooms = holders.filter(([id, place]) => place.SpaceId === id);
  if (storeys.length > 0) return storeys.map(([, place]) => ({ ElementId, ...place, SpaceId: rooms[0]?.[0] ?? -1 }));
  const [room] = rooms.filter(([, place]) => place.StoreyId >= 0).sort(([, a], [, b]) => a.StoreyId - b.StoreyId);
  return room ? [{ ElementId, ...room[1] }] : [];
}

/** Resolve the spatial table from the live relationships of an edited session. */
export function parquetSpatialRows(
  store: IfcDataStore,
  overlay: EffectiveRelationshipOverlay,
  relationships: RelationshipRows,
  effective: EffectiveEntityIndex,
): SpatialRow[] {
  const typeOf = (id: number) => IfcTypeEnumFromString(effective.typeOf(id) ?? '');
  const edges = effectiveSpatialEdges(store, {
    relationships: overlay,
    isDeleted: (id) => effective.isDeleted(id),
    typeName: (id) => normalizeIfcTypeName(effective.typeOf(id) ?? ''),
  });
  // Only a container the project holds gives a row, as without edits. One that a
  // partial source lists outside its tree (#14614) keeps the rows it has there.
  const spatial = store.spatialHierarchy;
  const inTree = spatial ? placesInTree(spatial) : undefined;
  // @raw-entity-enumeration-ok which containers a partial source lists; what they hold comes from the live relationships
  const partial = (id: number) => !inTree?.has(id) && (spatial?.byStorey.has(id) || spatial?.bySpace.has(id)) === true;
  const counts = (id: number) => edges.inProject(id) || partial(id);

  const places = new Map<number, Place>();
  /** File-supplied parents can form a cycle, so the climb is a loop with a visited set. */
  const placeOf = (containerId: number): Place => {
    const path: number[] = [];
    let current: number | undefined = containerId;
    const seen = new Set<number>();
    while (current !== undefined && !places.has(current) && !seen.has(current) && effective.has(current)) {
      seen.add(current);
      path.push(current);
      current = edges.treeParent(current);
    }
    let place = (current === undefined ? undefined : places.get(current)) ?? NOWHERE;
    for (const id of path.reverse()) places.set(id, place = placeBelow(place, id, typeOf(id)));
    return place;
  };

  const rows: SpatialRow[] = [];
  for (const id of new Set(relationships.TargetId)) {
    if (!effective.has(id) || isSpatialStructureType(typeOf(id))) continue;
    let holders = edges.containers(id);
    if (holders.length === 0) {
      // An element a container aggregates directly is its member too, unless
      // something contains it: the rule of the parsed hierarchy (#14614).
      const whole = edges.wholeOf(id);
      holders = whole !== undefined && isSpatialStructureType(typeOf(whole)) ? [whole] : [];
    }
    rows.push(...rowsOf(id, holders.filter(counts).map((holder) => [holder, placeOf(holder)] as const)));
  }
  rows.sort((a, b) => a.ElementId - b.ElementId);
  return rows;
}

/** The place of every container in the parsed project trees. */
function placesInTree(spatialHierarchy: NonNullable<IfcDataStore['spatialHierarchy']>): Map<number, Place> {
  const places = new Map<number, Place>();
  const stack: Array<[SpatialNode, Place]> = spatialRoots(spatialHierarchy).map((root) => [root, NOWHERE]);
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, parent] = next;
    const place = placeBelow(parent, node.expressId, node.type);
    places.set(node.expressId, place);
    for (const child of node.children) stack.push([child, place]);
  }
  return places;
}

/** Resolve the spatial table directly from a parsed `IfcDataStore` hierarchy when no overlay is supplied. */
export function parquetSourceSpatialRows(
  spatialHierarchy: NonNullable<IfcDataStore['spatialHierarchy']>,
): SpatialRow[] {
  const places = placesInTree(spatialHierarchy);
  const holders = new Map<number, Array<[containerId: number, place: Place]>>();
  const hold = (elementId: number, containerId: number, unplaced: Place) => {
    const holder: [number, Place] = [containerId, places.get(containerId) ?? unplaced];
    const known = holders.get(elementId);
    if (known) known.push(holder); else holders.set(elementId, [holder]);
  };
  // A partial source can list a storey its tree lacks; its place is itself.
  // @raw-entity-enumeration-ok source-only branch: a supplied mutationView takes the effective relationship-row path above
  for (const [storeyId, elementIds] of spatialHierarchy.byStorey) {
    for (const id of elementIds) hold(id, storeyId, { ...NOWHERE, StoreyId: storeyId });
  }
  // @raw-entity-enumeration-ok source-only branch: live sessions return before this parsed hierarchy walk
  for (const [spaceId, elementIds] of spatialHierarchy.bySpace) {
    for (const id of elementIds) hold(id, spaceId, { ...NOWHERE, SpaceId: spaceId });
  }
  return [...holders].flatMap(([id, held]) => rowsOf(id, held));
}
