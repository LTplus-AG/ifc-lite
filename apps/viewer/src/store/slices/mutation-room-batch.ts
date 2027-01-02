/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A modelling transaction can yield to a room rebuild between commits (#14874). */
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { bottomGapLike, splitOver } from './mutation-history-gap.js';
import { dropFromChangeSets, recordHistory } from './mutation-history-record.js';
import { elementMutation, elementStepOf } from './mutation-room-element-replay.js';
import { elementActions, RoomElements, stepFrom } from './mutation-room-element-step.js';
import { publishedInSession, publishedTreeMoves, rememberPublishedEdit } from './mutation-room-history.js';

/** Extend only the rebuilt structural step of the current run. The following
 * commit may replace a relationship the first one made. Replaying either
 * commit separately would check the intermediate parent against the room. */
export function recordRoomBatch(state: ViewerState, modelId: string, edits: readonly Mutation[], tags: ReadonlyMap<string, string>, batch?: string) {
  const session = state.collabSession;
  if (!session || batch === undefined || !edits.some(edit => publishedTreeMoves(edit, session))) return recordHistory(state, modelId, edits);
  const stack = state.undoStacks.get(modelId) ?? [];
  for (let i = stack.length - 1; i >= 0; i--) {
    const previous = stack[i];
    if (tags.get(previous.id) !== batch || splitOver(previous)) break;
    const prior = elementStepOf(previous);
    if (!prior || !publishedInSession(previous, session)) continue;
    const old = state.mutationViews.get(modelId), from = state.models.get(modelId)?.ifcDataStore;
    const editor = state.storeEditors.get(modelId);
    if (!old || !from || !editor) break;
    const context = {
      old, from, session, target: { dataStore: from, modelId, view: old, editor },
      elements: new RoomElements(session), held: new Map<string, unknown>(),
      removedOf: (id: number) => state.removedNewEntities.get(`${modelId}:${id}`),
      meshesOf: (id: number) => state.removedMeshes.get(`${modelId}:${id}`)?.meshes,
    };
    const actions = elementActions(edits, tags, context);
    const action = actions.values().next().value;
    if (!action) break;
    const step = stepFrom(action, 'after', context, prior);
    if (!step || step === 'changed') break;
    const next = elementMutation(action[0], step);
    rememberPublishedEdit(next, session);
    const remaining = bottomGapLike(stack.slice(0, i).concat(stack.slice(i + 1)), stack);
    const undoStacks = new Map(state.undoStacks).set(modelId, remaining);
    const combined = edits.flatMap(edit => edit === action[0] ? [next] : actions.has(edit) ? [] : [edit]);
    return recordHistory({ ...state, undoStacks, ...dropFromChangeSets(state, [previous]) }, modelId, combined);
  }
  return recordHistory(state, modelId, edits);
}
