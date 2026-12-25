/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which elements an edit moved in the tree of the file (#14789): the relationships it changed, before and after it.
 * Only what differs counts. The other elements of an edited relationship can be somewhere else in the room by now.
 */

import { IfcTypeEnum, IfcTypeEnumFromString, isSpatialStructureType, RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { attributeNamesForStore } from './schema-attribute-names';

const CONTAINMENT = 'IFCRELCONTAINEDINSPATIALSTRUCTURE';
const TREE_RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
  [CONTAINMENT]: ['RelatingStructure', 'RelatedElements'],
  IFCRELAGGREGATES: ['RelatingObject', 'RelatedObjects'],
  IFCRELNESTS: ['RelatingObject', 'RelatedObjects'],
};
const TYPES = Object.keys(TREE_RELATIONS);
export const isTreeRelation = (type: string): boolean => TYPES.includes(type.toUpperCase());

export interface TreeRelation { type: string; parent: number; children: ReadonlySet<number> }

/** The edits of a model, as they are or as they were. */
interface Edits {
  isDeleted(id: number): boolean;
  getNewEntity(id: number): Pick<NewEntity, 'type' | 'attributes'> | null | undefined;
  getPositionalMutationsForEntity(id: number): ReadonlyMap<number, unknown> | null | undefined;
}

function referencedId(value: unknown): number | null {
  const id = typeof value === 'string' && value[0] === '#' ? Number(value.slice(1)) : value;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

const BASE_EDITS: Edits = {
  isDeleted: () => false,
  getNewEntity: () => null,
  getPositionalMutationsForEntity: () => null,
};

/** The relationship as it stands with the edits; null when it is no tree relationship, or is gone. */
function relationFrom(
  store: IfcDataStore,
  edits: Edits,
  id: number,
  record: Pick<NewEntity, 'type' | 'attributes'> | null | undefined,
): TreeRelation | null {
  if (edits.isDeleted(id)) return null;
  const type = record?.type.toUpperCase() ?? '', slots = TREE_RELATIONS[type];
  if (!record || !slots) return null;
  const names = attributeNamesForStore(store, record.type), edited = edits.getPositionalMutationsForEntity(id);
  const read = (name: string): unknown => {
    const index = names.indexOf(name);
    return edited?.has(index) ? edited.get(index) : record.attributes[index];
  };
  const parent = referencedId(read(slots[0])), listed = read(slots[1]);
  if (parent === null || !Array.isArray(listed)) return null;
  return { type, parent, children: new Set(listed.map(referencedId).filter((child): child is number => child !== null)) };
}

function relationAt(store: IfcDataStore, edits: Edits, id: number): TreeRelation | null {
  return relationFrom(store, edits, id, edits.getNewEntity(id) ?? store.getEntity?.(id));
}

/** What an edit is about to change: the records with these ids, as they stand. */
export interface TreeBefore {
  relations: ReadonlyMap<number, TreeRelation | null>;
  /** Those of the ids that are deleted. An undo can bring them back. */
  deleted: readonly number[];
}

export function treeBefore(store: IfcDataStore, edits: Edits, ids: Iterable<number>): TreeBefore {
  const relations = new Map<number, TreeRelation | null>(), deleted: number[] = [];
  for (const id of ids) {
    relations.set(id, relationAt(store, edits, id));
    if (edits.isDeleted(id)) deleted.push(id);
  }
  return { relations, deleted };
}

export interface TreeMove {
  child: number;
  /** The element it was part of or contained in, and the one it is now; null for none. */
  from: number | null;
  to: number | null;
}

/** An element can be contained in a storey and part of an assembly. Containment decides, as for whoever reads the room. */
interface Places { contained?: number; part?: number }

function addPlaces(places: Map<number, Places>, { type, parent, children }: TreeRelation): void {
  for (const child of children) {
    const of = places.get(child) ?? {};
    places.set(child, type === CONTAINMENT ? { ...of, contained: parent } : { ...of, part: parent });
  }
}

/** The elements that are somewhere else than `before`, or nowhere. One that came back has no place it was at. */
export function treeMoves(store: IfcDataStore, view: MutablePropertyView, before: TreeBefore): TreeMove[] {
  const was = new Map<number, Places>(), is = new Map<number, Places>(), moved = new Set<number>();
  for (const [id, old] of before.relations) {
    const now = relationAt(store, view, id), same = old !== null && now !== null && old.parent === now.parent;
    for (const child of old?.children ?? []) if (!same || !now.children.has(child)) moved.add(child);
    for (const child of now?.children ?? []) if (!same || !old.children.has(child)) moved.add(child);
    if (old) addPlaces(was, old);
    if (now) addPlaces(is, now);
  }
  const back = new Set(before.deleted.filter((id) => !view.isDeleted(id) && !before.relations.get(id) && !relationAt(store, view, id)));
  for (const id of back) moved.add(id);
  // One added here has no edge in the room, and one that is deleted leaves with its record.
  for (const id of moved) if (view.isDeleted(id) || view.getNewEntity(id)) moved.delete(id);
  if (moved.size === 0) return [];

  let others: Map<number, Places> | undefined;
  let ownedBySource: Set<string> | undefined;
  const isSpatial = (id: number): boolean => {
    const type = view.getNewEntity(id)?.type ?? store.getEntity?.(id)?.type ?? store.entities.getTypeName(id);
    const kind = IfcTypeEnumFromString(type);
    return isSpatialStructureType(kind) && kind !== IfcTypeEnum.IfcProject;
  };
  /** What the relationships that did not change say. Finding them goes through all there are, so only when it matters. */
  const other = (child: number): Places => {
    if (!others) {
      others = new Map();
      ownedBySource = new Set();
      // Read source relations through getEntitiesByType so reconstructed IFCX room stores (whose STEP
      // entityIndex.byType is empty) still see their hydrated relationship records, with view edits and deletions applied.
      const sourceRecords = TYPES.flatMap((type) => store.getEntitiesByType?.(type) ?? []);
      for (const entity of sourceRecords) {
        if (store.sourceKind === 'tabular') {
          const base = relationFrom(store, BASE_EDITS, entity.expressId, entity);
          if (base) {
            const kind = base.type === CONTAINMENT ? 'c' : 'p';
            for (const item of base.children) ownedBySource.add(`${kind}:${base.parent}:${item}`);
          }
        }
        if (before.relations.has(entity.expressId)) continue;
        const relation = relationFrom(store, view, entity.expressId, entity);
        if (relation) addPlaces(others, relation);
      }
      for (const entity of view.getNewEntities()) {
        if (!isTreeRelation(entity.type) || before.relations.has(entity.expressId)) continue;
        const relation = relationFrom(store, view, entity.expressId, entity);
        if (relation) addPlaces(others, relation);
      }
    }
    const found = others.get(child) ?? {};
    // In a reconstructed IFCX room model, a file element's storey or assembly place rides `children` edges into
    // `store.relationships` even when no IfcRel* entity was ever materialized in the room. Fall back to those
    // implicit edges unless an explicit source relationship already owned that edge (and was edited or deleted).
    if (store.sourceKind !== 'tabular' || !store.relationships) return found;
    let { contained, part } = found;
    if (contained === undefined || part === undefined) {
      const childSpatial = isSpatial(child);
      const parents = [
        ...store.relationships.getRelated(child, RelationshipType.ContainsElements, 'inverse'),
        ...store.relationships.getRelated(child, RelationshipType.Aggregates, 'inverse'),
      ];
      for (const parent of parents) {
        if (view.isDeleted(parent)) continue;
        if (isSpatial(parent) && !childSpatial) {
          if (contained === undefined && !ownedBySource!.has(`c:${parent}:${child}`)) contained = parent;
        } else if (part === undefined && !ownedBySource!.has(`p:${parent}:${child}`)) {
          part = parent;
        }
      }
    }
    return { contained, part };
  };
  const placeOf = (child: number, changed: Places = {}): number | null =>
    changed.contained ?? other(child).contained ?? changed.part ?? other(child).part ?? null;
  return [...moved].flatMap((child) => {
    const from = back.has(child) ? null : placeOf(child, was.get(child)), to = placeOf(child, is.get(child));
    return from === to ? [] : [{ child, from, to }];
  });
}
