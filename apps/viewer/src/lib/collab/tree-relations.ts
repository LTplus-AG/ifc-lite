/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which elements an edit moved in the tree of the file (#14789): the relationships it changed, before and after it.
 * Only what differs counts. The other elements of an edited relationship can be somewhere else in the room by now.
 */

import type { MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { attributeNamesForStore } from './schema-attribute-names';

const CONTAINMENT = 'IFCRELCONTAINEDINSPATIALSTRUCTURE';
export const TREE_RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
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

/** The relationship as it stands with the edits; null when it is no tree relationship, or is gone. */
function relationAt(store: IfcDataStore, edits: Edits, id: number): TreeRelation | null {
  if (edits.isDeleted(id)) return null;
  const record = edits.getNewEntity(id) ?? store.getEntity?.(id), type = record?.type.toUpperCase() ?? '', slots = TREE_RELATIONS[type];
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
  /** The relationship that places it now. */
  by: number | null;
}

interface Place { parent: number; by: number }
/** An element can be contained in a storey and part of an assembly. Containment decides, as for whoever reads the room. */
interface Places { contained?: Place; part?: Place }

function addPlaces(places: Map<number, Places>, by: number, { type, parent, children }: TreeRelation): void {
  for (const child of children) {
    const of = places.get(child) ?? {};
    places.set(child, type === CONTAINMENT ? { ...of, contained: { parent, by } } : { ...of, part: { parent, by } });
  }
}

/** The elements that are somewhere else than `before`, or nowhere. One that came back has no place it was at. */
export function treeMoves(store: IfcDataStore, view: MutablePropertyView, before: TreeBefore): TreeMove[] {
  const was = new Map<number, Places>(), is = new Map<number, Places>(), moved = new Set<number>();
  for (const [id, old] of before.relations) {
    const now = relationAt(store, view, id), same = old !== null && now !== null && old.parent === now.parent;
    for (const child of old?.children ?? []) if (!same || !now.children.has(child)) moved.add(child);
    for (const child of now?.children ?? []) if (!same || !old.children.has(child)) moved.add(child);
    if (old) addPlaces(was, id, old);
    if (now) addPlaces(is, id, now);
  }
  const back = new Set(before.deleted.filter((id) => !view.isDeleted(id) && !before.relations.get(id) && !relationAt(store, view, id)));
  for (const id of back) moved.add(id);
  // One added here has no edge in the room, and one that is deleted leaves with its record.
  for (const id of moved) if (view.isDeleted(id) || view.getNewEntity(id)) moved.delete(id);
  if (moved.size === 0) return [];

  let others: Map<number, Places> | undefined;
  /** What the relationships that did not change say. Finding them goes through all there are, so only when it matters. */
  const other = (child: number): Places => {
    if (!others) {
      others = new Map();
      const added = view.getNewEntities().filter(({ type }) => isTreeRelation(type)).map(({ expressId }) => expressId);
      // @raw-entity-enumeration-ok relationAt reads each through the view, which leaves out deleted ones; added ones are listed beside them
      for (const id of [...TYPES.flatMap((type) => store.entityIndex.byType.get(type) ?? []), ...added]) {
        const relation = before.relations.has(id) ? null : relationAt(store, view, id);
        if (relation) addPlaces(others, id, relation);
      }
    }
    return others.get(child) ?? {};
  };
  const placeOf = (child: number, changed: Places = {}): Place | undefined =>
    changed.contained ?? other(child).contained ?? changed.part ?? other(child).part;
  return [...moved].flatMap((child) => {
    const from = back.has(child) ? null : placeOf(child, was.get(child))?.parent ?? null, to = placeOf(child, is.get(child));
    return from === (to?.parent ?? null) ? [] : [{ child, from, to: to?.parent ?? null, by: to?.by ?? null }];
  });
}
