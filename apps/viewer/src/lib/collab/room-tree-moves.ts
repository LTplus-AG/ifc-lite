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

/** After an edit of `records`, or its undo or redo: hang the elements they place under the parent they name now. */
export function mirrorTreeMoves(state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, records: Iterable<number>): void {
  const session = state.collabSession, api = liveCollabAttempt()?.apis?.tree;
  if (session && api && roomSlotFor(state, modelId) && state.canCollabEdit()) moveEdges(session, api, store, view, records);
}

function moveEdges(session: CollabSession, api: RoomTreeApi, store: IfcDataStore, view: MutablePropertyView, records: Iterable<number>): void {
  const relations = [...new Set(records)].map((id) => relationAt(store, view, id)).filter((each): each is Relation => each !== null);
  if (relations.length === 0) return;
  // Containment decides over being a part of something, as it does for whoever reads the room.
  const contained = relations.some(({ type }) => type !== CONTAINMENT) ? containedIn(store, view) : null;
  const wanted = new Map<string, string>();
  for (const { type, parent, children } of relations) {
    const holder = pathForEntity(store, parent);
    if (!holder) continue;
    for (const child of children) {
      const path = type !== CONTAINMENT && contained?.has(child) ? null : pathForEntity(store, child);
      if (path) wanted.set(path, holder);
    }
  }
  const entities = session.doc.getMap('entities');
  session.transact(() => {
    for (const [child, held] of holdersOf(session.doc, wanted)) {
      const parent = wanted.get(child)!;
      const target = (entities.get(parent) as { get(key: string): Children | undefined } | undefined)?.get('children');
      if (!target) continue;
      const elsewhere = held.filter(({ holder }) => holder !== parent);
      if (elsewhere.length === held.length) {
        // The name is the seed's own, the child's path, unless something else has it there.
        let name = child;
        for (let n = 2; target.get(name) !== undefined; n++) name = `${child}#${n}`;
        api.setChild(session.doc, parent, name, child);
      }
      for (const { holder, name } of elsewhere) api.removeChild(session.doc, holder, name);
    }
  });
}
