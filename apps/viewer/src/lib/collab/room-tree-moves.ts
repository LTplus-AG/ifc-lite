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

interface Relation { type: string; parent: number; children: number[] }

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
  return { type, parent, children: listed.map(referencedId).filter((child): child is number => child !== null) };
}

/** Every element that some storey, or other place, contains. */
function containedIn(store: IfcDataStore, view: MutablePropertyView): Set<number> {
  const contained = new Set<number>();
  const added = view.getNewEntitiesOfType('IfcRelContainedInSpatialStructure').map(({ expressId }) => expressId);
  for (const id of [...store.entityIndex.byType.get(CONTAINMENT) ?? [], ...added]) {
    for (const child of relationAt(store, view, id)?.children ?? []) contained.add(child);
  }
  return contained;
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

type RoomEntity = { get(key: 'children'): Children | undefined; get(key: 'meta'): { get(key: string): unknown } | undefined };

/**
 * Where each element of the shared model that `relations` place belongs, by path. One that was added since is left out:
 * the document has the time it was made, and no edge to it.
 */
function placesOf(session: CollabSession, store: IfcDataStore, view: MutablePropertyView, relations: readonly Relation[]): Map<string, string> {
  const entities = session.doc.getMap('entities') as unknown as { get(path: string): RoomEntity | undefined };
  const places = new Map<string, string>(), parts: Array<{ child: number; path: string; parent: string }> = [];
  for (const { type, parent, children } of relations) {
    const holder = pathForEntity(store, parent);
    if (!holder || !entities.get(holder)?.get('children')) continue;
    for (const child of children) {
      const path = pathForEntity(store, child), entity = path ? entities.get(path) : undefined;
      if (!path || !entity || entity.get('meta')?.get('createdAt') !== undefined) continue;
      if (type === CONTAINMENT) places.set(path, holder);
      else parts.push({ child, path, parent: holder });
    }
  }
  // Containment decides over being a part of something, as it does for whoever reads the room.
  const contained = parts.length > 0 ? containedIn(store, view) : null;
  for (const { child, path, parent } of parts) if (!contained?.has(child)) places.set(path, parent);
  return places;
}

/**
 * After an edit of `records`, or its undo or redo: hang the elements they place under the parent they name now. An
 * element whose parent is gone from the room gets its edge back this way too. Returns what takes the moves back.
 */
export function mirrorTreeMoves(state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, records: Iterable<number>): () => void {
  const session = state.collabSession, api = liveCollabAttempt()?.apis?.tree;
  if (!session || !api || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return () => {};
  const relations = [...new Set(records)].map((id) => relationAt(store, view, id)).filter((each): each is Relation => each !== null);
  const places = relations.length > 0 ? placesOf(session, store, view, relations) : new Map<string, string>();
  if (places.size === 0) return () => {};
  return moveEdges(session, api, places);
}

function moveEdges(session: CollabSession, api: RoomTreeApi, places: ReadonlyMap<string, string>): () => void {
  const { doc } = session, undo: Array<() => void> = [];
  const takeBack = () => session.transact(() => { for (const step of undo.splice(0).reverse()) step(); });
  const holders = holdersOf(doc, places);
  try {
    session.transact(() => {
      for (const [child, parent] of places) {
        const held = holders.get(child) ?? [];
        if (!held.some(({ holder }) => holder === parent)) {
          const siblings = (doc.getMap('entities').get(parent) as RoomEntity).get('children');
          // The name is the seed's own, the child's path, unless something else has it there.
          let name = child;
          for (let n = 2; siblings?.get(name) !== undefined; n++) name = `${child}#${n}`;
          api.setChild(doc, parent, name, child);
          undo.push(() => api.removeChild(doc, parent, name));
        }
        for (const { holder, name } of held) {
          if (holder === parent) continue;
          api.removeChild(doc, holder, name);
          undo.push(() => api.setChild(doc, holder, name, child));
        }
      }
    });
  } catch (error) {
    takeBack();
    throw error;
  }
  return takeBack;
}
