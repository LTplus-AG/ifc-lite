/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The history step of a move or a turn that only the room holds (#14874).
 *
 * Someone who joined a room has a model without the placement records of the file, so moving an element of the file
 * writes its placement in the room and nothing in the model. The step holds that placement from before and after.
 * `mutation-room-move.ts` replays it: it writes to the room itself, so nothing else mirrors it.
 */

import { generateMutationId } from '@ifc-lite/mutations';
import { yawOf } from '@/lib/collab/placement-sweep.js';
import { noteOrigin } from '@/lib/collab/sent-edits.js';
import { recordHistory } from './mutation-history-record.js';
import { recordMutationBatch } from './mutation-history-replay.js';
import { mirroredSession, rememberPublishedEdit } from './mutation-room-history.js';
import { roomMoveStep, samePlacement } from './mutation-room-move.js';
import type { MutationGet, MutationSet } from './mutationSlice.editor.js';

/** Run `move`, which writes the placement of `entityId` to the room, and record it as one step, or as part of
 * `batchId`. False when the room did not take it. */
export function recordRoomMove(
  get: MutationGet, set: MutationSet, modelId: string, entityId: number, move: () => boolean, batchId?: string,
): boolean {
  const before = get().readCollabPlacement(modelId, entityId);
  if (!move()) return false;
  const after = get().readCollabPlacement(modelId, entityId), session = mirroredSession(get(), modelId);
  if (!session || !before || !after || samePlacement(before, after)) return true;
  const step = roomMoveStep({ id: generateMutationId(), type: 'SESSION_EDIT', timestamp: Date.now(), modelId, entityId }, entityId);
  const [x, y, z] = before.location, [toX, toY, toZ] = after.location;
  rememberPublishedEdit(step, session, { placement: {
    entityId, delta: [toX - x, toY - y, toZ - z], yaw: yawOf(after) - yawOf(before), applied: true, places: structuredClone({ before, after }),
  } });
  const view = get().getMutationView(modelId);
  if (view) noteOrigin(view, [step.id], 'sent');
  if (batchId === undefined) set((s) => recordHistory(s, modelId, [step]));
  else recordMutationBatch(set, modelId, [step], batchId);
  return true;
}
