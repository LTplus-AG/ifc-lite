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
import { liveCollabAttempt } from './session-attempt';
import { roomStoreyNoticesFor } from './room-storey-notices';
import { treeMoves, type TreeBefore, type TreeMove } from './tree-relations';

export interface RoomTreeApi {
  setChild(doc: CollabSession['doc'], path: string, role: string, childPath: string): void;
  removeChild(doc: CollabSession['doc'], path: string, role: string): boolean;
}

type Children = { get(name: string): string | undefined; forEach(each: (child: string, name: string) => void): void };
type RoomEntity = { get(key: 'children'): Children | undefined };
interface RoomEntities { get(path: string): RoomEntity | undefined; forEach(each: (entity: RoomEntity, path: string) => void): void }
const entitiesOf = (doc: CollabSession['doc']): RoomEntities => doc.getMap<RoomEntity>('entities');

interface Edge { holder: string; name: string }
interface HeldEdge extends Edge { child: string }
export interface RoomTreeEdgeMove { readonly child: string; readonly from: string | null; readonly to: string | null }
type EdgeMove = RoomTreeEdgeMove;
type Holders = ReadonlyMap<string, readonly Edge[]>;

let collectedMoves: RoomTreeEdgeMove[] | null = null;

/** Run `action` and collect the room tree edge moves that forward `mirrorTreeMoves` calls applied during it (#14874). */
export function collectRoomTreeMoves<T>(action: () => T): { result: T; moves: RoomTreeEdgeMove[] } {
  const previous = collectedMoves, moves: RoomTreeEdgeMove[] = [];
  collectedMoves = moves;
  try { return { result: action(), moves }; }
  finally { collectedMoves = previous; }
}

/** The entities whose `children` map currently holds `child` in the room document. */
export function roomHoldersOf(doc: CollabSession['doc'], child: string): string[] {
  const holders: string[] = [];
  entitiesOf(doc).forEach((entity, holder) => {
    entity.get('children')?.forEach((value) => { if (value === child) holders.push(holder); });
  });
  return holders;
}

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

/** The moves in terms of the room, without those of elements or to places it does not have. */
function inRoom(entities: RoomEntities, store: IfcDataStore, moves: readonly TreeMove[]): EdgeMove[] {
  return moves.flatMap(({ child, from, to }) => {
    const path = pathForEntity(store, child), target = to === null ? null : pathForEntity(store, to);
    if (!path || !entities.get(path) || (to !== null && (!target || !entities.get(target)?.get('children')))) return [];
    return [{ child: path, from: from === null ? null : pathForEntity(store, from), to: target }];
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

/** Capture the old parent kind while a history replay can still read it from the room. */
export function storeySourcesBeforeReplay(
  doc: CollabSession['doc'], store: IfcDataStore, before: TreeBefore,
): ReadonlySet<string> {
  const notices = roomStoreyNoticesFor(doc), sources = new Set<string>();
  if (!notices) return sources;
  for (const relation of before.relations.values()) {
    const path = relation && pathForEntity(store, relation.parent);
    if (path && notices.isStorey(path)) sources.add(path);
  }
  return sources;
}

/**
 * After an edit, or its undo or redo (`replay`): hang the elements that it moved since `before` under the parent they
 * have now. On undo or redo, one that someone else moved or that hangs in more than one storey stays as it is; a new
 * move to a storey places it there and removes all other edges. Records and parents that come back have to be in the
 * room by then. Returns what takes the moves back.
 */
export function mirrorTreeMoves(
  state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, before: TreeBefore,
  { replay, sourceStoreys }: { replay?: 'undo' | 'redo'; sourceStoreys?: ReadonlySet<string> } = {},
): () => void {
  const session = state.collabSession, api = liveCollabAttempt()?.apis?.tree;
  if (!session || !api || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return () => {};
  const entities = entitiesOf(session.doc), allMoves = treeMoves(store, view, before, { includeNew: true });
  const moves = inRoom(entities, store, allMoves.filter(({ child }) => !view.getNewEntity(child)));
  // Elements added during this session have no tree edge in the room, so they are skipped for edge writes,
  // but subsequent moves (or history replays) still emit advisory storey notices (#14789).
  const addedNoticeMoves = inRoom(entities, store, allMoves.filter(({ child, from }) => Boolean(view.getNewEntity(child))
    && (from !== null || replay !== undefined)));
  const restored = heldByRestored(entities, store, view, before);
  if (moves.length + restored.length + addedNoticeMoves.length === 0) return () => {};
  const holders = holdersOf(entities, new Set([...moves, ...restored].map(({ child }) => child)));
  const due = moves.filter(({ child, from, to }) => {
    const held = holders.get(child) ?? [];
    if (held.length > 0) return (!replay && to !== null) || held.every(({ holder }) => holder === from);
    // Without an edge it had no place, or one that is gone. On replay, otherwise someone took it from there; a new move still places it.
    return to !== null && (!replay || from === null || !entities.get(from));
  });
  // What went elsewhere while its parent was gone stays there, unless this step is what brings it back.
  const back = new Map(due.map(({ child, to }) => [child, to])), parents = new Set(restored.map(({ holder }) => holder));
  const outdated = restored.filter(({ holder, child }) => back.get(child) !== holder
    && (holders.get(child) ?? []).some((other) => !parents.has(other.holder)));
  const takeBack = moveEdges(session, api, due, addedNoticeMoves, outdated, holders, replay, sourceStoreys);
  if (replay === undefined && collectedMoves && due.length > 0) {
    for (const move of due) collectedMoves.push(move);
  }
  return takeBack;
}

/** Replay previously recorded room tree edge moves (`direction`: undo reverses `from`/`to`). Returns rollback. */
export function applyRoomTreeEdgeMoves(
  session: CollabSession,
  moves: readonly RoomTreeEdgeMove[],
  direction: 'undo' | 'redo',
): () => void {
  if (moves.length === 0) return () => {};
  const api = liveCollabAttempt()?.apis?.tree;
  if (!api) throw new Error('the room cannot move elements in its tree');
  const { doc } = session, entities = entitiesOf(doc);
  const directed: EdgeMove[] = direction === 'undo'
    ? [...moves].reverse().map(({ child, from, to }) => ({ child, from: to, to: from }))
    : moves.map(({ child, from, to }) => ({ child, from, to }));
  for (const { child, to } of directed) {
    if (!entities.get(child)) throw new Error(`the room no longer has ${child}`);
    if (to !== null && !entities.get(to)?.get('children')) throw new Error(`the room no longer has ${to}`);
  }
  const holders = holdersOf(entities, new Set(directed.map(({ child }) => child)));
  const notices = roomStoreyNoticesFor(doc), sourceStoreys = new Set<string>();
  if (notices) for (const { from } of directed) if (from && notices.isStorey(from)) sourceStoreys.add(from);
  return moveEdges(session, api, directed, [], [], holders, direction, sourceStoreys);
}

function moveEdges(
  session: CollabSession, api: RoomTreeApi, moves: readonly EdgeMove[], addedNoticeMoves: readonly EdgeMove[],
  outdated: readonly HeldEdge[], holders: Holders, replay: 'undo' | 'redo' | undefined,
  sourceStoreys?: ReadonlySet<string>,
): () => void {
  if (moves.length + addedNoticeMoves.length + outdated.length === 0) return () => {};
  const { doc } = session, entities = entitiesOf(doc), undo: Array<() => void> = [];
  const takeBack = () => session.transact(() => { for (const step of undo.splice(0).reverse()) step(); });
  try {
    session.transact(() => {
      const noticeMoves = addedNoticeMoves.length > 0 ? [...moves, ...addedNoticeMoves] : moves;
      const takeBackNotices = noticeMoves.length > 0 ? roomStoreyNoticesFor(doc)?.record(noticeMoves, sourceStoreys) : undefined;
      if (takeBackNotices) undo.push(takeBackNotices);
      for (const { holder, name, child } of outdated) {
        undo.push(() => api.setChild(doc, holder, name, child));
        api.removeChild(doc, holder, name);
      }
      for (const { child, from, to } of moves) {
        const held = holders.get(child) ?? [];
        const existing = to === null ? undefined : held.find(({ holder }) => holder === to);
        const left = !replay && to !== null
          ? held.filter((edge) => edge !== existing)
          : held.filter(({ holder }) => holder === from);
        if (to !== null) {
          let name = existing?.name ?? child;
          if (!existing) {
            const siblings = entities.get(to)?.get('children');
            // The name is the seed's own, the child's path, unless something else has it there.
            for (let n = 2; siblings?.get(name) !== undefined; n++) name = `${child}#${n}`;
          }
          // Always write the target edge anew so a concurrent removal of an older copy cannot leave the child orphaned.
          api.setChild(doc, to, name, child);
          if (!existing) {
            undo.push(() => {
              // A storey that is gone cannot take it back: then it keeps its new place, rather than none.
              if (left.length > 0 && !left.some(({ holder }) => entities.get(holder))) return;
              // One that had no edge before goes back to no storey without leaving the model.
              if (left.length === 0) api.setChild(doc, to, name, to);
              api.removeChild(doc, to, name);
            });
          }
        }
        for (const { holder, name } of left) {
          undo.push(() => { if (entities.get(holder)) api.setChild(doc, holder, name, child); });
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
