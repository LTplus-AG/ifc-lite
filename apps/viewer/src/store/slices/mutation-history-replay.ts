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
import type { Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { hasAppearanceHistoryEntry, replayAppearanceHistory } from '@/lib/appearance/history.js';
import { applyRedoToView, applyUndoToView } from './mutation-history-apply.js';
import { inverseMutationTargets, markReverted, pruneInverseMutationTargets } from './mutation-inverse-registry.js';
import { newMutationBatchId, withMutationBatchTags } from './mutation-batch-tags.js';
import { remeshForBatch } from '@/lib/remesh/remesh-registry.js';
import { moveChangeSetEntries, recordHistory } from './mutation-history-record.js';
import { isGeorefMutation } from './mutation-history-prune.js';
import { isLegacyMutationRef } from '@/sdk/adapters/model-compat';
import { transientMutationDenialReason } from '../mutation-permission.js';
import { toast } from '@/components/ui/toast';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { isPartInUse } from './mutation-parts-in-use.js';
import { mirrorSlotStep } from './mutation-room-slots.js';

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
function moveTop(s: ViewerState, direction: Direction, modelId: string, moved: readonly Mutation[]): Partial<ViewerState> {
  const { source, destination } = stackKeys(direction);
  const from = new Map(s[source]);
  from.set(modelId, (from.get(modelId) ?? []).slice(0, -moved.length));
  const to = new Map(s[destination]);
  to.set(modelId, [...(to.get(modelId) ?? []), ...moved]);
  return { [source]: from, [destination]: to, mutationVersion: s.mutationVersion + 1, ...moveChangeSetEntries(s, moved, direction) };
}

/** Georeference edits live in `georefMutations`, not in the view. */
function replayGeorefStep(set: Set, modelId: string, mutation: Mutation, direction: Direction): void {
  set((s) => ({ ...moveTop(s, direction, modelId, [mutation]), ...georefPatch(s, modelId, mutation, direction) }));
}

export function georefPatch(s: ViewerState, modelId: string, mutation: Mutation, direction: Direction): Partial<ViewerState> {
  const [, entityKey, field] = mutation.attributeName!.split('.');
  const entity = entityKey as 'projectedCRS' | 'mapConversion';
  const value = direction === 'undo' ? mutation.oldValue : mutation.newValue;
  const georefMutations = new Map(s.georefMutations);
  const modelMuts = { ...georefMutations.get(modelId) };
  const entityMuts = { ...modelMuts[entity] } as Record<string, unknown>;
  if (value !== undefined && value !== null) entityMuts[field] = value;
  else delete entityMuts[field];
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
  const session = state.collabSession && roomSlotFor(state, modelId) ? state.collabSession : null;
  const replay = () => replayHistoryBatch(get, set, api, modelId, direction);
  if (session) session.transact(replay);
  else replay();
}

/** Apply one step of the view's own history, or of the command a synthetic step reverses. False without its view.
 * `created` holds the records the step's batch added, null for a mutation that is no batch. */
function replayStep(get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, mutation: Mutation, direction: Direction, created: ReadonlySet<number> | null): boolean {
  const inverseTarget = inverseMutationTargets(api).get(mutation.id);
  // A synthetic step replays the original command in the opposite direction.
  const target = inverseTarget ?? mutation;
  const view = viewForHistory(get(), modelId, target);
  if (!view) return false;
  if ((direction === 'undo') !== (inverseTarget !== undefined)) {
    if (created && target.type === 'CREATE_ENTITY' && isPartInUse(get(), modelId, view, target.entityId)) return true;
    applyUndoToView(get, set, modelId, view, target);
    // What the batch added is on its way out; only the records it edited go back to a value of their own.
    if (created && !created.has(target.entityId)) mirrorSlotStep(get(), modelId, view, target, created);
  } else {
    applyRedoToView(get, set, modelId, view, target);
    if (created) mirrorSlotStep(get(), modelId, view, target, created);
  }
  return true;
}

/** The records the batch on top of the stack added or, for a synthetic one, its original did. */
function createdByTop(api: StoreApi<ViewerState>, stack: readonly Mutation[], tags: ReadonlyMap<string, string>): ReadonlySet<number> | null {
  const top = stack[stack.length - 1], tag = top && tags.get(top.id);
  if (tag === undefined) return null;
  const created = new Set<number>();
  for (let i = stack.length - 1; i >= 0 && tags.get(stack[i].id) === tag; i--) {
    const target = inverseMutationTargets(api).get(stack[i].id) ?? stack[i];
    if (target.type === 'CREATE_ENTITY') created.add(target.entityId);
  }
  return created;
}

/** A step that failed part-way: put back what the run had applied, so it is still there to try again, and say so. */
function takeBack(get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, applied: readonly Mutation[], direction: Direction, created: ReadonlySet<number> | null, error: unknown): void {
  console.error(`${direction} failed and was taken back`, error);
  for (const mutation of applied) {
    try { replayStep(get, set, api, modelId, mutation, direction === 'undo' ? 'redo' : 'undo', created); }
    catch (restoreError) { console.error(`could not take back ${mutation.type} on #${mutation.entityId}`, restoreError); }
  }
  toast.error(`Could not ${direction} this change: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`);
}

/** Keep body, properties and restored identities in the same room transaction. */
function replayHistoryBatch(get: Get, set: Set, api: StoreApi<ViewerState>, modelId: string, direction: Direction): void {
  pruneInverseMutationTargets(api);
  const { source } = stackKeys(direction);
  const moved: Mutation[] = [];
  const flush = () => {
    if (moved.length === 0) return;
    const run = moved.splice(0);
    set((s) => moveTop(s, direction, modelId, run));
    markReverted(api, modelId, run, direction === 'undo');
    // Undoing a Revert puts the reverted edit back into effect.
    const targets = inverseMutationTargets(api);
    markReverted(api, modelId, run.flatMap((mutation) => targets.get(mutation.id) ?? []), direction === 'redo');
  };

  const created = createdByTop(api, get()[source].get(modelId) ?? [], get().mutationBatchTags);
  let batchId: string | undefined, failed = false;
  for (let first = true; ; first = false) {
    const stack = get()[source].get(modelId) ?? [];
    const mutation = stack[stack.length - 1 - moved.length];
    if (!mutation) break;
    const tag = get().mutationBatchTags.get(mutation.id);
    if (!first && (batchId === undefined || tag !== batchId)) break;
    batchId = tag;

    const inverseTarget = inverseMutationTargets(api).get(mutation.id);
    if (inverseTarget) {
      // The synthetic step replays the original command in the opposite
      // direction. Flush older members before a georef state update, as the
      // ordinary georef path below does.
      if (isGeorefMutation(inverseTarget)) {
        flush();
        set((s) => georefPatch(s, modelId, inverseTarget, direction === 'undo' ? 'redo' : 'undo'));
        moved.push(mutation);
        continue;
      }
    }

    if (hasAppearanceHistoryEntry(api, mutation.id)) {
      flush();
      if (replayAppearanceHistory(api, modelId, direction)) continue;
    }
    if (isGeorefMutation(mutation)) {
      flush();
      replayGeorefStep(set, modelId, mutation, direction);
      continue;
    }
    try {
      if (!replayStep(get, set, api, modelId, mutation, direction, created)) break;
    } catch (error) {
      takeBack(get, set, api, modelId, [mutation, ...moved.splice(0).reverse()], direction, created, error);
      failed = true;
      break;
    }
    moved.push(mutation);
  }
  flush();
  pruneInverseMutationTargets(api);
  // A batch that re-shaped elements re-meshes them from the restored view.
  if (!failed) remeshForBatch(get, modelId, batchId);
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
    // `recordHistory` always copies the stack: `withPlacementHistory` tells a
    // new operation from a replayed one by comparing the new top against the
    // PREVIOUS stack, so appending in place would hide this chunk from it.
    let tags = s.mutationBatchTags;
    if (continuing !== undefined && batchOwned.get(tags) === batchId) for (const m of mutations) tags.set(m.id, batchId);
    else batchOwned.set(tags = withMutationBatchTags(tags, mutations.map((m) => m.id), batchId), batchId);
    return { ...recordHistory(s, modelId, mutations), mutationBatchTags: tags };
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
