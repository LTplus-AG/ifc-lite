/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Undo / redo stack bookkeeping, and the one way a set of mutations that
 * were written straight to a `MutablePropertyView` becomes ONE undo step.
 *
 * Replay is iterative: one Ctrl+Z pops the top mutation and keeps popping
 * while the next top carries the same batch id (`mutation-batch-tags.ts`).
 * The popped run is committed to the stacks in a single store update, because
 * each store update costs ~0.4 ms of subscriber work, and the recursion this
 * replaces overflowed the call stack at ~10k mutations (#5861). Appearance
 * commands and georeference edits keep their own one-step handlers; the run
 * pending before one of them is committed first, so each sees its own
 * mutation on top of the stack.
 */

import type { StoreApi } from 'zustand';
import type { Mutation, NewEntity } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { hasAppearanceHistoryEntry, replayAppearanceHistory } from '@/lib/appearance/history.js';
import { applyRedoToView, applyUndoToView } from './mutation-history-apply.js';
import { completeRedoBatchMeshes, type RedoDeletionMeshItem } from './mutation-mesh-stash.js';
import { inverseMutationTargets, markReverted, pruneInverseMutationTargets } from './mutation-inverse-registry.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { remeshForBatch } from '@/lib/remesh/remesh-registry.js';
import { bottomGapLike, clearSplit, markSplit, splitOver, takeGap } from './mutation-history-gap.js';
import { moveChangeSetEntries } from './mutation-history-record.js';
import { recordRoomBatch } from './mutation-room-batch.js';
import { isGeorefMutation } from './mutation-history-prune.js';
import { applyMapConversionOrigin, getGeorefFieldOrigin, previousGeorefValue, type MapConversionField } from './georef-explicit-notes.js';
import { getModelForRef, isLegacyMutationRef } from '@/sdk/adapters/model-compat';
import { transientMutationDenialReason } from '../mutation-permission.js';
import { toast } from '@/components/ui/toast';
import { resolve } from '@/i18n/registry';
import { collabNotice } from '@/lib/collab/collab-notices.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { mirrorTreeMoves, storeySourcesBeforeReplay } from '@/lib/collab/room-tree-moves.js';
import { treeBefore } from '@/lib/collab/tree-relations.js';
import { ElementInUseError, PartsInUse } from './mutation-parts-in-use.js';
import { elementStepStatus } from './mutation-room-element-replay.js';
import { roomMovesGone } from './mutation-room-move.js';
import { mirrorSlotStep, prepareUnlinkReplay } from './mutation-room-slots.js';
import { mirrorMetadataReplayStep } from '@/sdk/adapters/store-adapter-metadata.js';

type Get = () => ViewerState;
type Set = (partial: Partial<ViewerState> | ((s: ViewerState) => Partial<ViewerState>)) => void;
type Direction = 'undo' | 'redo';
type StackKey = 'undoStacks' | 'redoStacks';

function viewForHistory(state: ViewerState, modelId: string, mutation: Mutation) {
  // Older histories can still refer to a separate historical overlay. Replay
  // the mutation against the view that wrote it if that view is still present.
  if (isLegacyMutationRef(state, modelId) && isLegacyMutationRef(state, mutation.modelId)) {
    return state.mutationViews.get(mutation.modelId) ?? state.getMutationView(modelId);
  }
  return state.getMutationView(modelId);
}

function stackKeys(direction: Direction): { source: StackKey; destination: StackKey } {
  return direction === 'undo'
    ? { source: 'undoStacks', destination: 'redoStacks' }
    : { source: 'redoStacks', destination: 'undoStacks' };
}

/** Move `moved` (popped top-first) from the source stack to the destination stack, and out of / back into its change set. */
function moveTop(
  s: ViewerState, direction: Direction, modelId: string, moved: readonly Mutation[], separate = false,
): Partial<ViewerState> {
  const { source, destination } = stackKeys(direction);
  const from = new Map(s[source]), to = new Map(s[destination]);
  const stack = from.get(modelId) ?? [], receiving = to.get(modelId);
  const prevTop = receiving?.at(-1);
  if (separate && prevTop && moved.length > 0) {
    const tag = s.mutationBatchTags.get(moved[0].id);
    if (tag !== undefined && s.mutationBatchTags.get(prevTop.id) === tag) markSplit(prevTop);
  }
  for (const mutation of moved) clearSplit(mutation);
  from.set(modelId, bottomGapLike(stack.slice(0, -moved.length), stack));
  to.set(modelId, bottomGapLike([...(receiving ?? []), ...moved], receiving));
  return { [source]: from, [destination]: to, mutationVersion: s.mutationVersion + 1, ...moveChangeSetEntries(s, moved, direction) };
}

/** Georeference edits live in `georefMutations`, not in the view. */
function replayGeorefStep(set: Set, modelId: string, mutation: Mutation, direction: Direction, separate = false): void {
  set((s) => ({ ...moveTop(s, direction, modelId, [mutation], separate), ...georefPatch(s, modelId, mutation, direction) }));
}

const POSITION_FIELDS: readonly MapConversionField[] = ['eastings', 'northings', 'orthogonalHeight'];

export function georefPatch(s: ViewerState, modelId: string, mutation: Mutation, direction: Direction): Partial<ViewerState> {
  const [, entityKey, field] = mutation.attributeName!.split('.');
  const entity = entityKey as 'projectedCRS' | 'mapConversion';
  const value = direction === 'undo' ? previousGeorefValue(mutation) : mutation.newValue;
  const georefMutations = new Map(s.georefMutations);
  const modelMuts = { ...georefMutations.get(modelId) };
  const entityMuts = { ...modelMuts[entity] } as Record<string, unknown>;
  if (value !== undefined && value !== null) entityMuts[field] = value;
  else delete entityMuts[field];
  if (entity === 'mapConversion') {
    const mapField = field as MapConversionField;
    const note = getGeorefFieldOrigin(mutation);
    if (value === undefined || value === null) {
      applyMapConversionOrigin(modelMuts, mapField, 'none');
    } else if (note) {
      // Only position fields downgrade `'none' -> 'implicit'` on undo (#15192: unstated 0 / geographic residue).
      // Non-position fields such as an authored `scale` return to `note.prev` (`'none'`) so they are not treated as viewer-filled.
      const target = direction === 'undo'
        ? (note.prev === 'none' && note.next === 'explicit' && POSITION_FIELDS.includes(mapField) ? 'implicit' : note.prev)
        : note.next;
      applyMapConversionOrigin(modelMuts, mapField, target);
    }
  }
  if (Object.keys(entityMuts).length === 0) delete modelMuts[entity];
  else modelMuts[entity] = entityMuts as typeof modelMuts[typeof entity];
  if (Object.keys(modelMuts).length === 0) georefMutations.delete(modelId);
  else georefMutations.set(modelId, modelMuts);
  return { georefMutations };
}

/** One undo or redo: the top mutation, or the whole batch it belongs to. */
export function replayHistory(get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, direction: Direction): void {
  if (transientMutationDenialReason()) return;
  const state = get();
  const { source } = stackKeys(direction), gap = takeGap(state[source].get(modelId));
  // A new map, since a button may only have been enabled for this.
  if (gap) return set({ [source]: new Map(state[source]), collabGeometryNotice: collabNotice.stepGone(direction, gap.reason) });
  const session = state.collabSession && roomSlotFor(state, modelId) ? state.collabSession : null;
  const topStack = state[source].get(modelId) ?? [];
  const topBatch = [...topStep(api, topStack, state.mutationBatchTags)];
  if (topBatch.length > 1 && (roomMovesGone(state, modelId, topStack.slice(-topBatch.length).reverse(), direction) || topBatch.some((m) => elementStepStatus(state, modelId, m, direction) === 'gone'))) {
    const raw = topStack.slice(topStack.length - topBatch.length).reverse();
    set((s) => ({ ...moveTop(s, direction, modelId, raw), collabGeometryNotice: collabNotice.stepGone(direction) }));
    markReverted(api, modelId, raw, direction === 'undo');
    return;
  }
  const replay = () => {
    const store = session && getModelForRef(state, modelId)?.ifcDataStore, view = session && state.getMutationView(modelId);
    const stack = state[stackKeys(direction).source].get(modelId) ?? [];
    const before = store && view ? treeBefore(store, view, recordsOfTop(api, stack, state.mutationBatchTags)) : null;
    const sourceStoreys = session && store && before ? storeySourcesBeforeReplay(session.doc, store, before) : undefined;
    const publish = session && store && view && state.mutationBatchTags.has(stack.at(-1)?.id ?? '')
      ? prepareUnlinkReplay(state, modelId, store, view, topStep(api, stack, state.mutationBatchTags))
      : undefined;
    const mirrorMoves = store && view && before
      ? () => mirrorTreeMoves(get(), modelId, store, view, before, { replay: direction, sourceStoreys })
      : undefined;
    replayHistoryBatch(get, set, api, modelId, direction, false, mirrorMoves, publish && (() => publish(get())));
  };
  if (session) session.transact(replay);
  else replay();
}

/** One run of undo or redo over the steps of a batch. */
interface Replay {
  get: Get; set: Set; api: StoreApi<ViewerState>; modelId: string;
  created: ReadonlySet<number> | null;
  stash: Map<string, NewEntity>;
  redoDeletes: RedoDeletionMeshItem[];
  inUse: PartsInUse;
}

function startReplay(get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, top: Mutation | undefined, created: ReadonlySet<number> | null): Replay {
  const target = top && (inverseMutationTargets(api).get(top.id) ?? top);
  const inUse = new PartsInUse(getModelForRef(get(), modelId)?.ifcDataStore ?? undefined,
    (target && viewForHistory(get(), modelId, target)) ?? undefined, created ?? new Set(target ? [target.entityId] : []));
  return { get, set, api, modelId, created, stash: new Map(), redoDeletes: [], inUse };
}

/** Apply one step of the view's own history, or of the command a synthetic step reverses. False without its view. */
function replayStep(replay: Replay, mutation: Mutation, direction: Direction): boolean {
  const { get, set, api, modelId, created, stash, redoDeletes } = replay;
  const inverseTarget = inverseMutationTargets(api).get(mutation.id);
  const target = inverseTarget ?? mutation;
  const view = viewForHistory(get(), modelId, target);
  if (!view) return false;
  const takingBack = (direction === 'undo') !== (inverseTarget !== undefined);
  const deferredDelete = !takingBack && target.type === 'DELETE_ENTITY';
  if (!deferredDelete && redoDeletes.length > 0) flushRedoDeletes(replay);
  if ((target.type !== 'CREATE_ENTITY' || !takingBack) && !deferredDelete) commitStash(replay);
  if (takingBack) {
    if (target.type === 'CREATE_ENTITY' && replay.inUse.mustStay(target.entityId)) return true;
    applyUndoToView(get, set, modelId, view, target, stash);
    if (!created?.has(target.entityId)) mirrorSlotStep(get(), modelId, view, target, created);
    if (!created?.has(target.entityId)) mirrorMetadataReplayStep(get(), modelId, view, target);
  } else {
    applyRedoToView(get, set, modelId, view, target, deferredDelete ? { stash, deletions: redoDeletes } : undefined);
    mirrorSlotStep(get(), modelId, view, target, created);
    mirrorMetadataReplayStep(get(), modelId, view, target);
  }
  return true;
}

const flushRedoDeletes = (replay: Replay): void => {
  if (replay.redoDeletes.length > 0) completeRedoBatchMeshes(replay.get, replay.set, replay.modelId, replay.redoDeletes.splice(0));
};

/** The records taken back so far, for a redo to restore, as part of a store update. */
function takeStash({ stash }: Replay): (s: ViewerState) => Partial<ViewerState> {
  if (stash.size === 0) return () => ({});
  const taken = [...stash];
  stash.clear();
  return (s) => ({ removedNewEntities: new Map([...s.removedNewEntities, ...taken]) });
}

const commitStash = (replay: Replay): void => { if (replay.stash.size > 0) replay.set(takeStash(replay)); };

/** The step on top of the stack: one mutation or a batch, and for a synthetic one what it reverses. */
function* topStep(api: StoreApi<ViewerState>, stack: readonly Mutation[], tags: ReadonlyMap<string, string>): Generator<Mutation> {
  const top = stack[stack.length - 1], tag = top && tags.get(top.id);
  for (let i = stack.length - 1; i >= 0 && (stack[i] === top || (tag !== undefined && tags.get(stack[i].id) === tag && !splitOver(stack[i]))); i--) {
    yield inverseMutationTargets(api).get(stack[i].id) ?? stack[i];
  }
}

/** The records the batch on top of the stack added; null when it is no batch. */
function createdByTop(api: StoreApi<ViewerState>, stack: readonly Mutation[], tags: ReadonlyMap<string, string>): ReadonlySet<number> | null {
  const top = stack[stack.length - 1];
  if (!top || tags.get(top.id) === undefined) return null;
  return new Set([...topStep(api, stack, tags)].filter(({ type }) => type === 'CREATE_ENTITY').map(({ entityId }) => entityId));
}

/** The records the step on top of the stack adds, deletes or writes a slot of: a place in the tree is one of these. */
function recordsOfTop(api: StoreApi<ViewerState>, stack: readonly Mutation[], tags: ReadonlyMap<string, string>): ReadonlySet<number> {
  const types = ['CREATE_ENTITY', 'DELETE_ENTITY', 'UPDATE_POSITIONAL_ATTRIBUTE'];
  return new Set([...topStep(api, stack, tags)].filter(({ type }) => types.includes(type)).map(({ entityId }) => entityId));
}

const isDeferredDeleteStep = (api: StoreApi<ViewerState>, mutation: Mutation, direction: Direction): boolean => {
  const inv = inverseMutationTargets(api).get(mutation.id);
  return ((direction === 'undo') === (inv !== undefined)) && (inv ?? mutation).type === 'DELETE_ENTITY';
};

/** A step that failed part-way: put back what the run had applied, so it is still there to try again. */
function takeBack(failed: Replay, applied: readonly Mutation[], direction: Direction): boolean {
  let whole = true;
  const finishDeletes = (target: Replay) => {
    try { flushRedoDeletes(target); } catch (err) { whole = false; console.error('could not flush pending mesh removals during rollback', err); }
  };
  finishDeletes(failed); commitStash(failed);
  const reverse: Direction = direction === 'undo' ? 'redo' : 'undo';
  const replay = startReplay(failed.get, failed.set, failed.api, failed.modelId, applied[0], failed.created);
  for (const mutation of applied) {
    if (!isDeferredDeleteStep(failed.api, mutation, reverse)) finishDeletes(replay);
    try { replayStep(replay, mutation, reverse); }
    catch (err) { whole = false; console.error(`could not take back ${mutation.type} on #${mutation.entityId}`, err); }
  }
  finishDeletes(replay); commitStash(replay);
  return whole;
}

function reportFailure(direction: Direction, error: unknown, whole: boolean): void {
  console.error(`${direction} failed and was taken back`, error);
  const outcome = !whole ? 'NotWhole' : error instanceof ElementInUseError ? 'InUse' : 'Failed';
  toast.error(resolve(`notices.edit.${direction}${outcome}`));
}

/** Keep body, properties and restored identities in the same room transaction. `restoring` runs back what an undo or
 * redo that failed had moved: the caller reports, so it says nothing itself. False when it stopped before its end. */
function replayHistoryBatch(
  get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, direction: Direction,
  restoring = false, afterSteps?: () => () => void, afterComplete?: () => void,
): boolean {
  pruneInverseMutationTargets(api);
  const { source } = stackKeys(direction);
  const moved: Mutation[] = [];
  let pushed = false;
  const takeSeparate = () => { const separate = !restoring && !pushed; pushed = true; return separate; };
  const flush = () => {
    if (moved.length === 0) return commitStash(replay);
    const run = moved.splice(0), stashed = takeStash(replay), separate = takeSeparate();
    set((s) => ({ ...moveTop(s, direction, modelId, run, separate), ...stashed(s) }));
    markReverted(api, modelId, run, direction === 'undo');
    // Undoing a Revert puts the reverted edit back into effect.
    const targets = inverseMutationTargets(api);
    markReverted(api, modelId, run.flatMap((mutation) => targets.get(mutation.id) ?? []), direction === 'redo');
  };

  const start = get()[source].get(modelId) ?? [];
  const replay = startReplay(get, set, api, modelId, start[start.length - 1], createdByTop(api, start, get().mutationBatchTags));
  let batchId: string | undefined, failed = false, complete = true, rolledBackWhole = true;
  const rollback = (applied: readonly Mutation[], error: unknown): void => {
    let whole = takeBack(replay, applied, direction);
    // Members of this batch that went to the other stack before it failed come back too.
    const other = get()[stackKeys(direction).destination].get(modelId) ?? [];
    if (!restoring && pushed && batchId !== undefined && get().mutationBatchTags.get(other[other.length - 1]?.id ?? '') === batchId) {
      whole = replayHistoryBatch(get, set, api, modelId, direction === 'undo' ? 'redo' : 'undo', true) && whole;
    }
    if (restoring) console.error(`could not bring back the rest of a failed step (${direction})`, error);
    else reportFailure(direction, error, whole);
    failed = true;
    rolledBackWhole = whole;
  };
  const flushDeletes = (): boolean => {
    if (replay.redoDeletes.length === 0) return true;
    try { flushRedoDeletes(replay); return true; }
    catch (error) { rollback(moved.splice(0).reverse(), error); return false; }
  };
  for (let first = true; ; first = false) {
    const stack = get()[source].get(modelId) ?? [];
    const mutation = stack[stack.length - 1 - moved.length];
    if (!mutation) break;
    const tag = get().mutationBatchTags.get(mutation.id);
    if (!first && (batchId === undefined || tag !== batchId || splitOver(mutation))) break;
    batchId = tag;

    const inverseTarget = inverseMutationTargets(api).get(mutation.id);
    if (!isDeferredDeleteStep(api, mutation, direction) && !flushDeletes()) break;
    if (inverseTarget && isGeorefMutation(inverseTarget)) {
      flush();
      set((s) => georefPatch(s, modelId, inverseTarget, direction === 'undo' ? 'redo' : 'undo'));
      moved.push(mutation);
      continue;
    }
    if (hasAppearanceHistoryEntry(api, mutation.id)) {
      flush();
      if (replayAppearanceHistory(api, modelId, direction)) { pushed = true; continue; }
    }
    if (isGeorefMutation(mutation)) {
      flush();
      replayGeorefStep(set, modelId, mutation, direction, takeSeparate());
      continue;
    }
    try {
      if (!replayStep(replay, mutation, direction)) {
        complete = false;
        break;
      }
    } catch (error) {
      rollback([mutation, ...moved.splice(0).reverse()], error);
      break;
    }
    moved.push(mutation);
  }
  if (!failed) flushDeletes();
  if (!failed && (afterSteps || afterComplete)) {
    // Last, before the stack commits: a parent that comes back is in the room by now, and a failure here rolls back the
    // whole step (view, records and stack) together.
    let undoMoves: (() => void) | undefined;
    try {
      undoMoves = afterSteps?.();
      if (complete && !restoring) afterComplete?.();
    } catch (error) {
      try { undoMoves?.(); }
      catch (restoreError) { console.error('could not take back tree moves', restoreError); }
      rollback(moved.splice(0).reverse(), error);
    }
  }
  if (failed && !rolledBackWhole && afterSteps && !restoring) {
    // A step that failed and could only be taken back in part still left changes in the view; mirror what stayed.
    try { afterSteps(); }
    catch (error) { console.error('could not mirror remaining tree moves after a partial rollback', error); }
  }
  flush();
  pruneInverseMutationTargets(api);
  // A batch that re-shaped elements re-meshes them from the restored view.
  if (!failed) remeshForBatch(get, modelId, batchId);
  return complete && !failed;
}

/**
 * Record mutations a bulk writer already applied to `modelId`'s view (Bulk
 * editor, CSV import) as ONE undo step: push them, tag them with one batch
 * id, clear the redo branch, mark the model dirty and bump `mutationVersion`,
 * all in a single store update. Returns the batch id, or null when empty.
 *
 * A chunked writer records each chunk as it is applied, passing the id the
 * first chunk returned, so the run stays one undo step while an edit that
 * lands during one of its yields keeps its place in commit order instead of
 * sitting below the whole run (#5958). See `recordRun` in
 * `lib/model-placement/history.ts`.
 */
export function recordMutationBatch(
  set: Set,
  modelId: string,
  mutations: readonly Mutation[],
  continuing?: string,
): string | null {
  if (mutations.length === 0) return null;
  const batchId = continuing ?? newMutationBatchId();
  set((s) => {
    // Keep a fresh stack so placement history can distinguish an append from a replay.
    let tags = s.mutationBatchTags;
    if (continuing !== undefined && batchOwned.get(tags) === batchId) for (const m of mutations) tags.set(m.id, batchId);
    else batchOwned.set(tags = withMutationBatchTags(tags, mutations.map((m) => m.id), batchId), batchId);
    return { ...recordRoomBatch(s, modelId, mutations, tags, continuing), mutationBatchTags: tags };
  });
  return batchId;
}

/**
 * The tag map this module copied for a batch that later chunks may extend.
 * A later chunk of that batch adds to it in place instead of copying every
 * tag of the session again (a 100k-entity Bulk run is 200 chunks). Every
 * other writer replaces the map, which ends the ownership, and nothing
 * compares tag maps by reference.
 */
const batchOwned = new WeakMap<Map<string, string>, string>();
