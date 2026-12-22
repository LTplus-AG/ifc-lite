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
import { effectiveSpatialMembers } from '@/lib/effective-spatial-members';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { IfcTypeEnum, IfcTypeEnumFromString, isSpaceLikeSpatialType, isSpaceLikeSpatialTypeName, isSpatialStructureTypeName, isStoreyLikeSpatialTypeName, type SpatialHierarchy, type SpatialNode } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import { effectiveStoreyElevation, readStoreyInventory } from '@ifc-lite/create';
import { effectiveTreeEntityName } from './effectiveTypeEntities.js';
import { indexSpatialNodes } from './spatialElements.js';

export function effectiveSpatialProject(store: IfcDataStore, view: MutablePropertyView | null | undefined): SpatialNode | undefined {
  const project = store.spatialHierarchy?.project;
  if (!project || !view?.hasPendingChanges()) return project;
  return derivedState(store, view, project,
    (tracked, structure) => rebuildSpatialProject(store, tracked, project, parsedSpatialNodes(project, view), structure),
    () => sessionSpatialStructure(store, view));
}

function rebuildSpatialProject(
  store: IfcDataStore, view: MutablePropertyView, project: SpatialNode,
  parsedNodes: ReadonlyMap<number, SpatialNode>, structure: ReadonlyMap<number, readonly number[]>,
): SpatialNode {
  const inventory = readStoreyInventory(store, view);
  const live = new Map(inventory.storeys.map((storey) => [storey.expressId, storey]));
  // Direct members, live, element by element: a parsed element stays listed unless a
  // relationship now places it in another container or it was deleted (a partial or
  // native source may list contents with no relationship behind them), and whatever live
  // relationships place in the container is added: what it contains, then what it
  // aggregates and nothing contains (#14614).
  const deleted = view.getTombstones();
  const containerOf = new Map<number, number>();
  for (const rel of inventory.relationships) {
    if (rel.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') for (const child of rel.children) containerOf.set(child, rel.parent);
  }
  const decomposes = (type: string) => type === 'IFCRELAGGREGATES' || type === 'IFCRELNESTS';
  const holderOf = (id: number) => containerOf.get(id) ?? inventory.incoming.get(id)?.find((rel) => decomposes(rel.type))?.parent;
  const isContainer = (id: number) => isSpatialStructureTypeName(effectiveContextType(store, view, id));
  const members = (containerId: number, parsed: readonly number[] = []): number[] => {
    const listed = new Set(parsed.filter((id) => (holderOf(id) ?? containerId) === containerId && !deleted.has(id)));
    const held = inventory.outgoing.get(containerId) ?? [];
    for (const rel of held) {
      if (rel.type !== 'IFCRELCONTAINEDINSPATIALSTRUCTURE') continue;
      for (const id of rel.children) if (!listed.has(id) && !isContainer(id)) listed.add(id);
    }
    for (const rel of held) {
      if (!decomposes(rel.type)) continue;
      // A part parsed as a container keeps its own row when it is retyped.
      for (const id of rel.children) if (!listed.has(id) && !parsedNodes.has(id) && holderOf(id) === containerId && !isContainer(id)) listed.add(id);
    }
    return [...listed];
  };

  /** A container created this session, which the parsed tree cannot hold. */
  const created = (expressId: number): SpatialNode => ({
    expressId, type: IfcTypeEnumFromString(effectiveContextType(store, view, expressId)),
    name: live.get(expressId)?.Name ?? effectiveTreeEntityName(store, view, expressId, ''),
    children: [], elements: effectiveSpatialMembers(store, view, expressId),
  });

  // A retyped container shows its new class if that is a Site, Building, storey
  // or facility; as a room or product it keeps the row it had (#14441). A storey
  // row stands for a level: a room, or a container of more than rooms, that is
  // retyped to a storey keeps its row too, else what it holds has none when
  // several models are open.
  const retyped = new Map([...view.getTypeMutations()].map(([id, { newType }]) => [id, normalizeIfcTypeName(newType)]));
  const typeOf = ({ expressId, type }: SpatialNode, holdsContainers: boolean): IfcTypeEnum => {
    const now = expressId === project.expressId ? undefined : retyped.get(expressId);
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
    const elements = members(node.expressId, node.elements);
    const sameElements = elements.length === node.elements.length && elements.every((id, i) => id === node.elements[i]);
    if (!storey) return changed || !sameElements ? { ...node, children, elements } : node;
    const name = effectiveTreeEntityName(store, view, node.expressId, node.name);
    const elevation = record?.elevation ?? node.elevation;
    if (!changed && sameElements && name === node.name && elevation === node.elevation) return node;
    return { ...node, children, name, elevation, elements };
  };

  return rebuild(project) ?? project;
}

/**
 * The storey rows of a model, `[storeyId, contained, liveNode]`: the parsed
 * `byStorey` rows when nothing changed, else the live storeys of the
 * effective tree (an added storey has no parsed row; a deleted one is gone).
 */
export function effectiveStoreyRows(
  hierarchy: SpatialHierarchy, project: SpatialNode | undefined, index: ReadonlyMap<number, SpatialNode>,
): Array<[number, readonly number[], SpatialNode | undefined]> {
  if (!project || project === hierarchy.project) return [...hierarchy.byStorey.entries()].map(([id, elements]) => [id, elements, undefined]);
  // Every level the parsed rows had (IFC4.3 facility parts included), plus storeys added this session.
  // A storey retyped to a Building is a row of the tree instead (#14441).
  const parsed = indexSpatialNodes(hierarchy.project);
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
  const inventory = readStoreyInventory(store, view);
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
