/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { overlayRestoreCount, type MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '../index.js';

// A Changes-drawer Revert is an ordinary new undo step, but its replay uses
// the original mutation's existing inverse/forward handlers. This private
// mapping keeps viewer-only history metadata out of the published API (#5902).
interface HistoryRegistry {
  inverseTargets: Map<string, Mutation>;
}
const byStore = new WeakMap<StoreApi<ViewerState>['getState'], HistoryRegistry>();

function historyRegistry(store: StoreApi<ViewerState>): HistoryRegistry {
  let entries = byStore.get(store.getState);
  if (!entries) {
    entries = { inverseTargets: new Map() };
    byStore.set(store.getState, entries);
  }
  return entries;
}

/** Edits out of effect, kept with the view whose append-only records they are. Two models can hold the same saved
 * edits, a single model goes by several ids, and a model opened again under its old id has a new view (#14717). */
const revertedByView = new WeakMap<MutablePropertyView, { ids: Set<string>; restores: number }>();
const NONE: ReadonlySet<string> = new Set();

/** The marks of `view`. They end when a saved overlay replaces its edits: that can bring back a marked one. */
function revertedIds(view: MutablePropertyView): Set<string> | undefined {
  const marks = revertedByView.get(view);
  return marks?.restores === overlayRestoreCount(view) ? marks.ids : undefined;
}

/** A discarded redo branch must not make an undone raw view record look like
 * an untracked direct write in the JSON delta (#5902). */
export function revertedMutationIds(store: StoreApi<ViewerState>, modelId: string): ReadonlySet<string> {
  const view = store.getState().getMutationView(modelId);
  return (view && revertedIds(view)) ?? NONE;
}

/** `view` took over the records of `others`, and with them what is out of effect. */
export function mergeReverted(view: MutablePropertyView, others: readonly MutablePropertyView[]): void {
  const ids = [view, ...others].flatMap(each => [...revertedIds(each) ?? []]);
  if (ids.length) revertedByView.set(view, { ids: new Set(ids), restores: overlayRestoreCount(view) });
}

/** The records of `view` were discarded. The same saved edits can be loaded into it again. */
export function forgetReverted(view: MutablePropertyView): void {
  revertedByView.delete(view);
}

/** Undo and Revert mark the edits they take out of effect; Redo, and undoing a Revert, take the mark off again.
 * Clearing the history afterwards must leave an edit that is in effect in the changes-only exports (#14717). */
export function markReverted(store: StoreApi<ViewerState>, modelId: string, mutations: Iterable<Mutation>, reverted: boolean): void {
  const view = store.getState().getMutationView(modelId);
  if (!view) return; // Georeference and appearance steps need no view, and leave no record in one.
  const ids = revertedIds(view) ?? new Set();
  revertedByView.set(view, { ids, restores: overlayRestoreCount(view) });
  for (const { id } of mutations) {
    if (reverted) ids.add(id);
    else ids.delete(id);
  }
}

export function inverseMutationTargets(store: StoreApi<ViewerState>): Map<string, Mutation> {
  return historyRegistry(store).inverseTargets;
}

/** Forget commands pruned by redo branching, model removal, or peer edits. */
export function pruneInverseMutationTargets(store: StoreApi<ViewerState>): void {
  const entries = byStore.get(store.getState)?.inverseTargets;
  if (!entries?.size) return;
  const { undoStacks, redoStacks } = store.getState();
  const retained = new Set<string>();
  for (const stacks of [undoStacks, redoStacks]) {
    for (const stack of stacks.values()) for (const mutation of stack) retained.add(mutation.id);
  }
  for (const id of entries.keys()) if (!retained.has(id)) entries.delete(id);
}
