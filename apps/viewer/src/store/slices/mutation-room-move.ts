/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo and redo of a move or a turn after the shared model was built again (#14874).
 *
 * The move was an edit of coordinates in the records of a new element. The rebuilt model has none of these records, only
 * the element and its placement in the room. So one step stands for the whole move and gives the element the placement
 * it had in the room before or after. When the element is somewhere else by then, the step does nothing and says so.
 */

import type { LocalPlacement } from '@ifc-lite/collab';
import type { Mutation } from '@ifc-lite/mutations';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import type { ViewerState } from '../index.js';
import { publishedEdit } from './mutation-room-history.js';

const ROOM_MOVE = 'Move in the shared room';
/** Roundoff-scale tolerance: adding a move and taking it off again seldom gives the exact bit pattern,
 *  while small real moves at large georeferenced coordinates stay distinct. */
const ROUNDOFF = 64 * Number.EPSILON;
const near = (a: number, b: number): boolean => Math.abs(a - b) <= ROUNDOFF * Math.max(1, Math.abs(a), Math.abs(b));
const sameVector = (a: readonly number[], b: readonly number[]): boolean => a.every((value, index) => near(value, b[index]));

export const samePlacement = (a: LocalPlacement, b: LocalPlacement): boolean => sameVector(a.location, b.location)
  && sameVector(a.axis ?? [0, 0, 1], b.axis ?? [0, 0, 1]) && sameVector(a.refDirection ?? [1, 0, 0], b.refDirection ?? [1, 0, 0]);

/** The step that stands for `mutation`, whose element is `entityId` in the rebuilt model. */
export function roomMoveStep({ id, timestamp, modelId }: Mutation, entityId: number): Mutation {
  return { id, type: 'SESSION_EDIT', sessionKind: ROOM_MOVE, timestamp, modelId, entityId };
}

/** Whether a rebuilt room-move step can no longer replay because the element moved elsewhere or is gone. */
export function roomMoveGone(state: ViewerState, modelId: string, mutation: Mutation, direction: 'undo' | 'redo'): boolean {
  if (mutation.sessionKind !== ROOM_MOVE) return false;
  const places = state.collabSession ? publishedEdit(mutation, state.collabSession)?.placement?.places : undefined;
  const now = places ? state.readCollabPlacement(modelId, mutation.entityId) : null;
  const [from, to] = direction === 'undo' ? [places?.after, places?.before] : [places?.before, places?.after];
  if (now && to && samePlacement(now, to)) return false;
  return !now || !from || !to || !samePlacement(now, from);
}

/** As `roomMoveGone` for one action, in replay order. Only the first move of an element starts from where it is now. */
export function roomMovesGone(state: ViewerState, modelId: string, mutations: readonly Mutation[], direction: 'undo' | 'redo'): boolean {
  const seen = new Set<number>();
  return mutations.some((mutation) => {
    if (mutation.sessionKind !== ROOM_MOVE || seen.has(mutation.entityId)) return false;
    seen.add(mutation.entityId);
    return roomMoveGone(state, modelId, mutation, direction);
  });
}

/** Nothing for a session edit of another kind. Throws when the room does not take the placement. */
export function replayRoomMove(get: () => ViewerState, set: (patch: Partial<ViewerState>) => void, modelId: string, mutation: Mutation, direction: 'undo' | 'redo'): void {
  if (mutation.sessionKind !== ROOM_MOVE) return;
  const state = get(), { entityId } = mutation;
  const places = state.collabSession ? publishedEdit(mutation, state.collabSession)?.placement?.places : undefined;
  const now = places ? state.readCollabPlacement(modelId, entityId) : null;
  const [from, to] = direction === 'undo' ? [places?.after, places?.before] : [places?.before, places?.after];
  if (now && to && samePlacement(now, to)) return;
  if (!now || !from || !to || !samePlacement(now, from)) return set({ collabGeometryNotice: collabNotice.stepGone(direction) });
  const delta: [number, number, number] = [to.location[0] - now.location[0], to.location[1] - now.location[1], to.location[2] - now.location[2]];
  // Writes the noted placement itself: turning a tilted element back does not give it the direction it had. Moves what is drawn too.
  if (!state.collabTranslateEntity(modelId, entityId, delta, to)) throw new Error(`the room did not take the placement of #${entityId}`);
}
