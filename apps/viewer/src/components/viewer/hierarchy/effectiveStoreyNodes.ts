/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parsed spatial tree with the session's spatial edits applied (#9013,
 * #14428): every container sits under the one that holds it now, by the rule
 * the eye, isolation and basket use. A container created this session is
 * listed, a deleted one is gone, and every storey shows its live Name and
 * elevation.
 *
 * Derived, never written back: the parsed tree stays the parse result, so
 * Undo and Redo of a storey edit need no bookkeeping here. Only the nodes on
 * the way to a changed container are copied; everything else is shared.
 */

import { derivedState } from '@/lib/derived-state';
import { parsedSpatialNodes, sessionSpatialStructure } from '@/lib/effective-spatial-children';
import { effectiveSpatialMembers, effectiveSpatialMembersReader } from '@/lib/effective-spatial-members';
import { entityOwnership, ownedAggregationRelationships } from '@/utils/entity-ownership';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { IfcTypeEnum, IfcTypeEnumFromString, RelationshipType, isSpaceLikeSpatialType, isSpaceLikeSpatialTypeName, isSpatialStructureTypeName, isStoreyLikeSpatialTypeName, spatialRoots, type SpatialHierarchy, type SpatialNode } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveStoreyElevation } from '@ifc-lite/create';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { isMutationRuntimeBridgeLoaded, readEffectiveStoreyInventory } from '@/store/slices/mutationRuntimeBridge.entry';
import { effectiveTreeEntityName } from './effectiveTreeEntityName.js';
import { indexSpatialNodes } from './spatialElements.js';

/** The live tree of every project of the file, the first one first (#16085). */
export function effectiveSpatialRoots(store: IfcDataStore, view: MutablePropertyView | null | undefined): readonly SpatialNode[] {
  const hierarchy = store.spatialHierarchy, parsed = spatialRoots(hierarchy);
  if (!hierarchy || parsed.length === 0 || !view?.hasPendingChanges()) return parsed;
  // Do not enter `derivedState` before the mutation bridge is hydrated:
  // reading unhydrated storey inventory / overlay relationships would drop
  // storeys and cache a stale tree for the unchanged mutation revision.
  if (!isMutationRuntimeBridgeLoaded()) {
    readEffectiveStoreyInventory(store, view);
    return parsed;
  }
  const nodes = parsedSpatialNodes(hierarchy, view);
  return derivedState(store, view, hierarchy.project,
    (tracked, { structure, members }) => rebuildSpatialRoots(store, tracked, parsed, nodes, structure, members),
    () => {
      const structure = sessionSpatialStructure(store, view);
      return { structure, members: sessionSpatialMembers(store, view, nodes, structure) };
    });
}

/** The live tree of the first project of the file. */
export function effectiveSpatialProject(store: IfcDataStore, view: MutablePropertyView | null | undefined): SpatialNode | undefined {
  return effectiveSpatialRoots(store, view)[0];
}

/**
 * The containers whose direct elements differ from the parsed tree in this
 * session, with their current ones, by the rule of the eye, isolation and
 * basket (#14614). Read from the whole overlay, so not through a tracked view.
 *
 * A listed element stays until a relationship places it elsewhere or it is
 * deleted: a partial or native source may list contents with no relationship
 * behind them (#9037). One the file only aggregates leaves with that aggregation.
 */
function sessionSpatialMembers(
  store: IfcDataStore, view: MutablePropertyView,
  parsedNodes: ReadonlyMap<number, SpatialNode>, structure: ReadonlyMap<number, readonly number[]>,
): ReadonlyMap<number, readonly number[]> {
  const membersOf = effectiveSpatialMembersReader(store, view);
  const related = ownedAggregationRelationships(store, view);
  const owns = entityOwnership(store, view);
  const unplaced = (id: number) => owns(id)
    && store.relationships.inverse.getEdges(id, RelationshipType.Aggregates).length === 0
    && [RelationshipType.ContainsElements, RelationshipType.Aggregates].every((type) => !related?.getRelated(id, type, 'inverse').length);
  const changed = new Map<number, readonly number[]>();
  for (const { expressId, elements: parsed = [] } of parsedNodes.values()) {
    const live = new Set(membersOf(expressId));
    const listed = new Set(parsed.filter((id) => live.has(id) || unplaced(id)));
    // An entity parsed as a container keeps its own row when it is retyped.
    for (const id of live) if (!parsedNodes.has(id)) listed.add(id);
    const now = [...listed];
    if (now.length !== parsed.length || now.some((id, i) => id !== parsed[i])) changed.set(expressId, now);
  }
  for (const id of [...structure.values()].flat()) if (!parsedNodes.has(id)) changed.set(id, membersOf(id));
  return changed;
}

function rebuildSpatialRoots(
  store: IfcDataStore, view: MutablePropertyView, roots: readonly SpatialNode[],
  parsedNodes: ReadonlyMap<number, SpatialNode>, structure: ReadonlyMap<number, readonly number[]>,
  members: ReadonlyMap<number, readonly number[]>,
): readonly SpatialNode[] {
  const inventory = readEffectiveStoreyInventory(store, view);
  if (!inventory) return roots;
  const rootIds = new Set(roots.map(({ expressId }) => expressId));
  const live = new Map(inventory.storeys.map((storey) => [storey.expressId, storey]));

  /** A container created this session, which the parsed tree cannot hold. */
  const created = (expressId: number): SpatialNode => ({
    expressId, type: IfcTypeEnumFromString(effectiveContextType(store, view, expressId)),
    name: live.get(expressId)?.Name ?? effectiveTreeEntityName(store, view, expressId, ''),
    children: [], elements: [...members.get(expressId) ?? []],
  });

  // A retyped container shows its new class if that is a Site, Building, storey
  // or facility; as a room or product it keeps the row it had (#14441). A storey
  // row stands for a level: a room, or a container of more than rooms, that is
  // retyped to a storey keeps its row too, else what it holds has none when
  // several models are open.
  const retyped = new Map([...view.getTypeMutations()].map(([id, { newType }]) => [id, canonicalEntityType(newType)]));
  const typeOf = ({ expressId, type }: SpatialNode, holdsContainers: boolean): IfcTypeEnum => {
    const now = rootIds.has(expressId) ? undefined : retyped.get(expressId);
    if (now === 'IfcBuildingStorey' && (holdsContainers || isSpaceLikeSpatialType(type))) return type;
    return now && isSpatialStructureTypeName(now) && !isSpaceLikeSpatialTypeName(now) && now !== 'IfcProject'
      ? IfcTypeEnumFromString(now) : type;
  };

  const rebuild = (parsed: SpatialNode): SpatialNode | null => {
    const held = structure.get(parsed.expressId);
    const current = held ? held.map((id) => parsedNodes.get(id) ?? created(id)) : parsed.children ?? [];
    const type = typeOf(parsed, current.some((child) => !isSpaceLikeSpatialType(child.type)));
    const node = type === parsed.type ? parsed : { ...parsed, type };
    const storey = type === IfcTypeEnum.IfcBuildingStorey;
    const record = live.get(node.expressId);
    if (storey && !record && !retyped.has(node.expressId)) return null;
    let changed = held !== undefined;
    const children: SpatialNode[] = [];
    for (const child of current) {
      const next = rebuild(child);
      if (next !== child) changed = true;
      if (next) children.push(next);
    }
    // An element moved here (or away) this session is listed where it now is.
    const moved = members.get(node.expressId);
    const elements = moved ? [...moved] : node.elements;
    if (!storey) return changed || moved ? { ...node, children, elements } : node;
    const name = effectiveTreeEntityName(store, view, node.expressId, node.name);
    const elevation = record?.elevation ?? node.elevation;
    if (!changed && !moved && name === node.name && elevation === node.elevation) return node;
    return { ...node, children, name, elevation, elements };
  };

  // The first project stays, as it does in the rest of the app; a later one can be deleted.
  return roots.filter((root, i) => i === 0 || !view.isDeleted(root.expressId)).map((root) => rebuild(root) ?? root);
}

/**
 * The storey rows of a model, `[storeyId, contained, liveNode]`: the parsed
 * `byStorey` rows when nothing changed, else the live storeys of the
 * effective tree (an added storey has no parsed row; a deleted one is gone).
 */
export function effectiveStoreyRows(
  hierarchy: SpatialHierarchy, project: SpatialNode | undefined, index: ReadonlyMap<number, SpatialNode>,
): Array<[number, readonly number[], SpatialNode | undefined]> {
  const roots = spatialRoots(hierarchy);
  if (!project || roots.every((root) => index.get(root.expressId) === root)) return [...hierarchy.byStorey.entries()].map(([id, elements]) => [id, elements, undefined]);
  // Every level the parsed rows had (IFC4.3 facility parts included), plus storeys added this session.
  // A storey retyped to a Building is a row of the tree instead (#14441).
  const parsed = indexSpatialNodes(roots);
  const wasStorey = (id: number) => parsed.get(id)?.type === IfcTypeEnum.IfcBuildingStorey;
  const rows: Array<[number, readonly number[], SpatialNode | undefined]> = [...index.values()]
    .filter((node) => node.type === IfcTypeEnum.IfcBuildingStorey || (hierarchy.byStorey.has(node.expressId) && !wasStorey(node.expressId)))
    .map((node) => [node.expressId, node.type === IfcTypeEnum.IfcBuildingStorey ? node.elements : hierarchy.byStorey.get(node.expressId) ?? [], node]);
  // A partial source can list a level in `byStorey` that its tree never had.
  // Only a level the parsed tree had can have been deleted; the others stay.
  for (const [id, elements] of hierarchy.byStorey) {
    if (!index.has(id) && !parsed.has(id)) rows.push([id, elements, undefined]);
  }
  return rows;
}

/**
 * Storeys added this session to a source with no project tree (#9013): the
 * parsed `byStorey` rows cannot list them, so they come from the overlay,
 * with their live direct members.
 */
export function addedStoreyRows(
  store: IfcDataStore, view: MutablePropertyView | null | undefined, hierarchy: SpatialHierarchy,
): Array<[number, readonly number[], undefined]> {
  if (!view || !view.getNewEntities().some((entity) => entity.type.toUpperCase() === 'IFCBUILDINGSTOREY')) return [];
  const inventory = readEffectiveStoreyInventory(store, view);
  if (!inventory) return [];
  return inventory.storeys
    .filter((storey) => view.getNewEntity(storey.expressId) && !hierarchy.byStorey.has(storey.expressId))
    .map((storey) => [storey.expressId, effectiveSpatialMembers(store, view, storey.expressId), undefined]);
}

export interface LiveStoreyRow {
  readonly storeyId: number;
  readonly elements: readonly number[];
  readonly name: string;
  /** Metres, as authored this session. */
  readonly elevation: number;
}

/**
 * Every storey row of a model with its live name and elevation (#9013): the
 * parsed or effective-tree rows, plus storeys added this session that neither
 * lists (e.g. under a building a partial tree omits). A container the tree
 * shows under its parsed class is not a storey row as well. A row with no live node
 * reads the session's edits directly; one deleted this session is dropped.
 */
export function liveStoreyRows(
  store: IfcDataStore, view: MutablePropertyView | null | undefined, hierarchy: SpatialHierarchy,
  project: SpatialNode | undefined, index: ReadonlyMap<number, SpatialNode>,
): LiveStoreyRow[] {
  const listedRows = effectiveStoreyRows(hierarchy, project, index);
  const listed = new Set(listedRows.map(([id]) => id));
  // A storey no container holds any more left the tree but still exists (#14428).
  for (const id of view?.hasPendingChanges() ? hierarchy.byStorey.keys() : []) {
    if (listed.has(id) || !isStoreyLikeSpatialTypeName(effectiveContextType(store, view!, id))) continue;
    listed.add(id);
    listedRows.push([id, effectiveSpatialMembers(store, view, id), undefined]);
  }
  const rows = [...listedRows, ...addedStoreyRows(store, view, hierarchy).filter(([id]) => !listed.has(id) && !index.has(id))];
  const out: LiveStoreyRow[] = [];
  for (const [storeyId, elements, live] of rows) {
    if (!live && view?.isDeleted(storeyId)) continue;
    const elevation = live?.elevation
      ?? (view ? effectiveStoreyElevation(store, view, storeyId) : hierarchy.storeyElevations.get(storeyId)) ?? 0;
    const fallbackName = store.entities.getName(storeyId) || `Storey #${storeyId}`;
    const name = live?.name || (view ? effectiveTreeEntityName(store, view, storeyId, fallbackName) : fallbackName);
    out.push({ storeyId, elements, name, elevation });
  }
  return out;
}
