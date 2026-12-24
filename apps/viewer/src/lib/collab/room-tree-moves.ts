/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element of the original file that moves to another storey moves for everyone in the room (#14789).
 *
 * The room has the place of the file's own elements as a `children` edge of their storey, written when it was shared.
 * An edit changes the relationship record instead, which readers do not follow for an element that has an edge. So the
 * edge moves along. It is what every version of the viewer reads, also those from before this.
 *
 * Elements added later have no edge: their place is read off their record (`readableSnapshot`).
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '@/store';
import { pathForEntity } from './entity-paths';
import { referencedPaths } from './entity-reference-wire';
import { roomSlotFor } from './room-model-target';
import { attributeNamesForStore } from './schema-attribute-names';
import { liveCollabAttempt } from './session-attempt';

export interface RoomTreeApi {
  setChild(doc: CollabSession['doc'], path: string, role: string, childPath: string): void;
  removeChild(doc: CollabSession['doc'], path: string, role: string): boolean;
}

const CONTAINMENT = 'IFCRELCONTAINEDINSPATIALSTRUCTURE';
const RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
  [CONTAINMENT]: ['RelatingStructure', 'RelatedElements'],
  IFCRELAGGREGATES: ['RelatingObject', 'RelatedObjects'],
  IFCRELNESTS: ['RelatingObject', 'RelatedObjects'],
};

interface Relation { id: number; type: string; parent: number; children: number[] }

function referencedId(value: unknown): number | null {
  const id = typeof value === 'string' && value[0] === '#' ? Number(value.slice(1)) : value;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

/** The relationship as it stands with the edits; null when it is no tree relationship, or is gone. */
function relationAt(store: IfcDataStore, view: MutablePropertyView, id: number): Relation | null {
  if (view.isDeleted(id)) return null;
  const record = view.getNewEntity(id) ?? store.getEntity?.(id), type = record?.type.toUpperCase() ?? '', slots = RELATIONS[type];
  if (!record || !slots) return null;
  const names = attributeNamesForStore(store, record.type), edited = view.getPositionalMutationsForEntity(id);
  const read = (name: string): unknown => {
    const index = names.indexOf(name);
    return edited?.has(index) ? edited.get(index) : record.attributes[index];
  };
  const parent = referencedId(read(slots[0])), listed = read(slots[1]);
  if (parent === null || !Array.isArray(listed)) return null;
  return { id, type, parent, children: listed.map(referencedId).filter((child): child is number => child !== null) };
}

/** Every relationship of these types, given in upper case. */
function relationsOf(store: IfcDataStore, view: MutablePropertyView, types: readonly string[]): Relation[] {
  const added = view.getNewEntities().filter(({ type }) => types.includes(type.toUpperCase())).map(({ expressId }) => expressId);
  return [...types.flatMap((type) => store.entityIndex.byType.get(type) ?? []), ...added]
    .map((id) => relationAt(store, view, id)).filter((each): each is Relation => each !== null);
}

/** Every element that some storey, or other place, contains. */
function containedIn(store: IfcDataStore, view: MutablePropertyView): Set<number> {
  return new Set(relationsOf(store, view, [CONTAINMENT]).flatMap(({ children }) => children));
}

type Children = { get(name: string): string | undefined; forEach(each: (child: string, name: string) => void): void };

/** Where each of `wanted` hangs in the room's tree. */
function holdersOf(doc: CollabSession['doc'], wanted: ReadonlyMap<string, string>): Map<string, Array<{ holder: string; name: string }>> {
  const holders = new Map<string, Array<{ holder: string; name: string }>>();
  doc.getMap('entities').forEach((entity, holder) => {
    (entity as { get(key: string): Children | undefined }).get('children')?.forEach((child, name) => {
      if (!wanted.has(child)) return;
      const known = holders.get(child);
      if (known) known.push({ holder, name });
      else holders.set(child, [{ holder, name }]);
    });
  });
  return holders;
}

type RoomEntity = { get(key: 'children'): Children | undefined; get(key: 'meta' | 'attributes'): { get(key: string): unknown } | undefined };
type RoomEntities = { get(path: string): RoomEntity | undefined };

const isMadeLater = (entity: RoomEntity): boolean => entity.get('meta')?.get('createdAt') !== undefined;

interface Places {
  /** The path of the holder each element belongs under, by the path of the element. */
  parents: Map<string, string>;
  /** Those that move only where they have an edge to move. */
  heldOnly: Set<string>;
}

/**
 * Where each element of the shared model that `relations` place belongs. One that was added since has no edge, and is
 * read off its record: it is left out when it was added here, and otherwise the document has the time it was made. The
 * document has that too for one of the file's own that was deleted before the share and came back. No record in the room
 * lists it, so it gets an edge.
 */
function placesOf(session: CollabSession, store: IfcDataStore, view: MutablePropertyView, relations: readonly Relation[]): Places {
  const entities = session.doc.getMap('entities') as unknown as RoomEntities;
  const places = new Map<string, string>(), heldOnly = new Set<string>(), parts: Array<{ child: number; path: string; parent: string }> = [];
  for (const { id, type, parent, children } of relations) {
    const holder = pathForEntity(store, parent), record = pathForEntity(store, id);
    if (!holder || !entities.get(holder)?.get('children')) continue;
    const listed = referencedPaths(record && entities.get(record)?.get('attributes')?.get(`bsi::ifc::prop::${RELATIONS[type][1]}`));
    for (const child of children) {
      const path = pathForEntity(store, child), entity = path ? entities.get(path) : undefined;
      if (!path || !entity || view.getNewEntity(child)) continue;
      if (listed.has(path) && isMadeLater(entity)) heldOnly.add(path);
      if (type === CONTAINMENT) places.set(path, holder);
      else parts.push({ child, path, parent: holder });
    }
  }
  // Containment decides over being a part of something, as it does for whoever reads the room.
  const contained = parts.length > 0 ? containedIn(store, view) : null;
  for (const { child, path, parent } of parts) if (!contained?.has(child)) places.set(path, parent);
  return { parents: places, heldOnly };
}

/**
 * After an edit of `records`, or its undo or redo: hang the elements they place under the parent they name now. An
 * element whose parent is gone from the room gets its edge back this way too, and so does one of `restored`, elements
 * whose delete was undone. Returns what takes the moves back.
 */
export function mirrorTreeMoves(
  state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, records: Iterable<number>, restored: readonly number[] = [],
): () => void {
  const session = state.collabSession, api = liveCollabAttempt()?.apis?.tree;
  if (!session || !api || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return () => {};
  const relations = [...new Set(records)].map((id) => relationAt(store, view, id)).filter((each): each is Relation => each !== null);
  const entities = session.doc.getMap('entities') as unknown as RoomEntities;
  const back = new Set(restored.filter((id) => {
    const path = pathForEntity(store, id), entity = path ? entities.get(path) : undefined;
    return !!entity && isMadeLater(entity) && !view.getNewEntity(id);
  }));
  if (back.size > 0) relations.push(...relationsOf(store, view, Object.keys(RELATIONS)).filter(({ children }) => children.some((id) => back.has(id))));
  const places = relations.length > 0 ? placesOf(session, store, view, relations) : null;
  if (!places || places.parents.size === 0) return () => {};
  return moveEdges(session, api, places);
}

function moveEdges(session: CollabSession, api: RoomTreeApi, { parents, heldOnly }: Places): () => void {
  const { doc } = session, entities = doc.getMap('entities'), undo: Array<() => void> = [];
  const takeBack = () => session.transact(() => { for (const step of undo.splice(0).reverse()) step(); });
  const holders = holdersOf(doc, parents);
  try {
    session.transact(() => {
      for (const [child, parent] of parents) {
        const held = holders.get(child) ?? [], left = held.filter(({ holder }) => holder !== parent);
        if (held.length === 0 && heldOnly.has(child)) continue;
        let added: string | undefined;
        undo.push(() => {
          // A storey that was removed since cannot take it back: then it keeps its new place, rather than none.
          const back = left.filter(({ holder }) => entities.has(holder));
          if (left.length > 0 && back.length === 0) return;
          for (const { holder, name } of back) api.setChild(doc, holder, name, child);
          if (added !== undefined) api.removeChild(doc, parent, added);
        });
        if (left.length === held.length) {
          const siblings = (entities.get(parent) as RoomEntity).get('children');
          // The name is the seed's own, the child's path, unless something else has it there.
          let name = child;
          for (let n = 2; siblings?.get(name) !== undefined; n++) name = `${child}#${n}`;
          added = name;
          api.setChild(doc, parent, name, child);
        }
        for (const { holder, name } of left) api.removeChild(doc, holder, name);
      }
    });
  } catch (error) {
    takeBack();
    throw error;
  }
  return takeBack;
}
