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
import { liveCollabAttempt } from './session-attempt';
import { TREE_RELATIONS, treeMoves, type TreeBefore, type TreeMove } from './tree-relations';

export interface RoomTreeApi {
  setChild(doc: CollabSession['doc'], path: string, role: string, childPath: string): void;
  removeChild(doc: CollabSession['doc'], path: string, role: string): boolean;
}

type Children = { get(name: string): string | undefined; forEach(each: (child: string, name: string) => void): void };
type RoomEntity = { get(key: 'children'): Children | undefined; get(key: 'meta' | 'attributes'): { get(key: string): unknown } | undefined };
interface RoomEntities { get(path: string): RoomEntity | undefined; forEach(each: (entity: RoomEntity, path: string) => void): void }
const entitiesOf = (doc: CollabSession['doc']): RoomEntities => doc.getMap<RoomEntity>('entities');

interface Edge { holder: string; name: string }
interface HeldEdge extends Edge { child: string }
interface EdgeMove { child: string; from: string | null; to: string | null }
type Holders = ReadonlyMap<string, readonly Edge[]>;

/** Where each of `wanted` hangs in the room's tree. */
function holdersOf(entities: RoomEntities, wanted: ReadonlySet<string>): Holders {
  const holders = new Map<string, Edge[]>();
  entities.forEach((entity, holder) => {
    entity.get('children')?.forEach((child, name) => {
      if (!wanted.has(child)) return;
      const known = holders.get(child);
      if (known) known.push({ holder, name });
      else holders.set(child, [{ holder, name }]);
    });
  });
  return holders;
}

/**
 * Whether readers take the place of `child` from the record `by` in the room. They do for one that was added after
 * sharing, which the document tells by the time it was made. It has that time too for one of the file's own that was
 * deleted before the share and came back, but no record in the room lists that one.
 */
function isReadOffRecord(entities: RoomEntities, store: IfcDataStore, child: string, by: number | null): boolean {
  if (by === null || entities.get(child)?.get('meta')?.get('createdAt') === undefined) return false;
  const path = pathForEntity(store, by), attributes = path ? entities.get(path)?.get('attributes') : undefined;
  return Object.values(TREE_RELATIONS).some(([, children]) => referencedPaths(attributes?.get(`bsi::ifc::prop::${children}`)).has(child));
}

/** The moves in terms of the room, without those of elements or to places it does not have. */
function inRoom(entities: RoomEntities, store: IfcDataStore, moves: readonly TreeMove[]): Array<EdgeMove & { by: number | null }> {
  return moves.flatMap(({ child, from, to, by }) => {
    const path = pathForEntity(store, child), target = to === null ? null : pathForEntity(store, to);
    if (!path || !entities.get(path) || (to !== null && (!target || !entities.get(target)?.get('children')))) return [];
    return [{ child: path, from: from === null ? null : pathForEntity(store, from), to: target, by }];
  });
}

/** What the elements hold that an undo brought back: as they were deleted, so without what happened to it since. */
function heldByRestored(entities: RoomEntities, store: IfcDataStore, view: MutablePropertyView, { deleted }: TreeBefore): HeldEdge[] {
  return deleted.flatMap((id) => {
    const holder = view.isDeleted(id) ? null : pathForEntity(store, id), held: HeldEdge[] = [];
    if (holder) entities.get(holder)?.get('children')?.forEach((child, name) => { held.push({ holder, name, child }); });
    return held;
  });
}

/**
 * After an edit, or its undo or redo: hang the elements that it moved since `before` under the parent they have now. One
 * that someone else moved in the meantime stays where they put it. Records and parents that come back have to be in the
 * room by then. Returns what takes the moves back.
 */
export function mirrorTreeMoves(state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, before: TreeBefore): () => void {
  const session = state.collabSession, api = liveCollabAttempt()?.apis?.tree;
  if (!session || !api || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return () => {};
  const entities = entitiesOf(session.doc), moves = inRoom(entities, store, treeMoves(store, view, before));
  const restored = heldByRestored(entities, store, view, before);
  if (moves.length + restored.length === 0) return () => {};
  const holders = holdersOf(entities, new Set([...moves, ...restored].map(({ child }) => child)));
  const due = moves.filter(({ child, from, to, by }) => {
    const held = holders.get(child) ?? [];
    if (held.length > 0) return held.some(({ holder }) => holder === from);
    // Without an edge it had no place, or one that is gone. Otherwise someone took it from there.
    return to !== null && (from === null || !entities.get(from)) && !isReadOffRecord(entities, store, child, by);
  });
  // What went elsewhere while its parent was gone stays there, unless this step is what brings it back.
  const back = new Map(due.map(({ child, to }) => [child, to])), parents = new Set(restored.map(({ holder }) => holder));
  const outdated = restored.filter(({ holder, child }) => back.get(child) !== holder
    && (holders.get(child) ?? []).some((other) => !parents.has(other.holder)));
  return moveEdges(session, api, due, outdated, holders);
}

function moveEdges(session: CollabSession, api: RoomTreeApi, moves: readonly EdgeMove[], outdated: readonly HeldEdge[], holders: Holders): () => void {
  if (moves.length + outdated.length === 0) return () => {};
  const { doc } = session, entities = entitiesOf(doc), undo: Array<() => void> = [];
  const takeBack = () => session.transact(() => { for (const step of undo.splice(0).reverse()) step(); });
  try {
    session.transact(() => {
      for (const { holder, name, child } of outdated) {
        undo.push(() => api.setChild(doc, holder, name, child));
        api.removeChild(doc, holder, name);
      }
      for (const { child, from, to } of moves) {
        const held = holders.get(child) ?? [], left = held.filter(({ holder }) => holder === from);
        let added: string | undefined;
        undo.push(() => {
          // A storey that is gone cannot take it back: then it keeps its new place, rather than none.
          const back = left.filter(({ holder }) => entities.get(holder));
          if (left.length > 0 && back.length === 0) return;
          for (const { holder, name } of back) api.setChild(doc, holder, name, child);
          if (to !== null && added !== undefined) api.removeChild(doc, to, added);
        });
        if (to !== null && !held.some(({ holder }) => holder === to)) {
          const siblings = entities.get(to)?.get('children');
          // The name is the seed's own, the child's path, unless something else has it there.
          let name = child;
          for (let n = 2; siblings?.get(name) !== undefined; n++) name = `${child}#${n}`;
          added = name;
          api.setChild(doc, to, name, child);
        }
        for (const { holder, name } of left) {
          // Removed from its only edge, a child leaves the model. One whose edge points at something else first stays in
          // it without a place, as in the file.
          if (to === null) api.setChild(doc, holder, name, holder);
          api.removeChild(doc, holder, name);
        }
      }
    });
  } catch (error) {
    takeBack();
    throw error;
  }
  return takeBack;
}
