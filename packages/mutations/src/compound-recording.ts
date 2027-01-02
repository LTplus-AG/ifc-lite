/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compound history for commits that rewrite or forget earlier overlay
 * entities (#6232 D5). A raw mutation journal cannot reconstruct those graphs. */
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { restoreCompoundInverse, type CompoundInverse } from './compound-inverse.js';
import type { ForgottenEntityOverlay } from './mutable-overlay-state.js';
import type { MutablePropertyView } from './mutable-property-view.js';
import type { Mutation } from './types.js';

export interface CompoundRecord {
  inverse: CompoundInverse;
  written: string[];
  /** Elements that a merged view edited too: undo derives their reference candidates anew (#14779). */
  reindex?: number[];
}
const records = new WeakMap<MutablePropertyView, Map<string, CompoundRecord>>();

/** Run a synchronous compound edit atomically and retain its complete
 * touched-entry inverse as one undo operation. The callback must write through
 * the supplied draft; external effects belong after this call returns. */
export function recordCompoundMutation<T>(view: MutablePropertyView, edit: (draft: MutablePropertyView) => T): T {
  const { result, inverse, written } = cooperativeOverlay(view).transact(edit, true);
  if (inverse) {
    let map = records.get(view);
    if (!map) records.set(view, map = new Map());
    const record = { inverse, written };
    for (const id of written) map.set(id, record);
  }
  return result;
}

/** Record an edit of a moved property as a compound: a raw inverse cannot
 * restore the source record and its edit flags. */
export function recordIfRenamed<T>(
  view: MutablePropertyView, id: number, set: string, name: string, skipHistory: boolean, edit: (draft: MutablePropertyView) => T,
): T {
  if (skipHistory) return edit(view);
  // Recreating the source also replaces state a raw deletion cannot
  // recover, including the marker that keeps a vacated set absent.
  const prior = view.getPropertyMutation(id, set, name, { includeReplaced: true });
  return prior?.renamedFrom || prior?.renameDestination || prior?.renameRemoval || prior?.deleteAll
    ? recordCompoundMutation(view, edit)
    : edit(view);
}

/** Keep compound undo records written in a draft after it is published. */
export function adoptCompoundRecords(draft: MutablePropertyView, view: MutablePropertyView): void {
  const adopted = records.get(draft);
  if (!adopted) return;
  let map = records.get(view);
  if (!map) records.set(view, map = new Map());
  for (const [id, record] of adopted) map.set(id, record);
}

/** The records that undo can still reach: their rows are in the journal, or an undo brings them back. */
export function compoundRecords(view: MutablePropertyView): CompoundRecord[] {
  const pending = new Set(records.get(view)?.values()), reached: CompoundRecord[] = [];
  if (!pending.size) return reached;
  const state = cooperativeOverlay(view).capture(), rows = new Set(Array.from(state.mutationHistory, row => row.id));
  for (const stash of state.forgottenEntityOverlay.values()) for (const row of stash.historyEntries) rows.add(row.id);
  for (let found = true; found;) {
    found = false;
    for (const record of pending) if (record.written.some(id => rows.has(id))) {
      for (const { mutation } of record.inverse.history) rows.add(mutation.id);
      pending.delete(record); reached.push(record); found = true;
    }
  }
  return reached;
}

/** Give a merged view the records of both views. */
export function replaceCompoundRecords(view: MutablePropertyView, merged: readonly CompoundRecord[]): void {
  records.set(view, new Map(merged.flatMap(record => record.written.map(id => [id, record] as const))));
}

/** The rows of `prior` that still exist, without the undone one. Rows restored
 * from an entity's stash return to their old places, so earlier steps are
 * still undone in order (#14532). */
function undoneHistory(current: Mutation[], prior: string[], undoneId: string, stash?: ForgottenEntityOverlay): Mutation[] {
  const rows = new Map(Array.from(current, row => [row.id, row] as const));
  const known = new Set(prior);
  const returned = new Map<string, Mutation[]>();
  stash?.historyEntries.forEach(({ id }, i) => {
    const row = rows.get(id);
    if (!row || known.has(id)) return;
    const anchor = stash.historyAnchors?.[i];
    const at = anchor && known.has(anchor) ? anchor : undoneId;
    const group = returned.get(at);
    if (group) group.push(row);
    else returned.set(at, [row]);
  });
  return prior.flatMap(id => {
    const row = id === undoneId ? undefined : rows.get(id);
    return [...returned.get(id) ?? [], ...row ? [row] : []];
  });
}

/** Undo the last N operations atomically. A recorded compound restores the
 * entire earlier graph and journal, including forgotten overlay records.
 * Other journal entries use the caller's inverse dispatcher. Returns the
 * number of mutation records reverted; a compound counts as one operation.
 * Allocated express IDs remain monotonic, so stale references cannot target
 * a different entity created after an undo. */
export function undoRecordedMutationOperations(
  view: MutablePropertyView,
  count: number,
  revertRaw: (draft: MutablePropertyView, mutation: Mutation) => void,
): number {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('Undo operation count must be a non-negative integer');
  const map = records.get(view);
  const consumed = new Set<CompoundRecord>();
  const reverted = view.runAtomic(draft => {
    let reverted = 0;
    for (let step = 0; step < count; step++) {
      const history = draft.getMutations();
      const last = history.at(-1);
      if (!last) break;
      const record = map?.get(last.id);
      const access = cooperativeOverlay(draft);
      if (record) {
        // A later raw operation must be undone first, never erased by a
        // checkpoint. Matching the current tail establishes this order.
        const state = access.capture();
        // The compound itself may end in a hidden detach. Its final written
        // row belongs to the checkpoint; only later hidden rows survive undo.
        const finalId = record.written.at(-1);
        const end = state.mutationHistory.findIndex(row => row.id === finalId) + 1;
        const suffix = state.mutationHistory.slice(Math.max(0, end - record.written.length), end).map(m => m.id);
        if (suffix.length !== record.written.length || suffix.some((id, i) => id !== record.written[i])) {
          throw new Error('Compound history changed; refusing to erase intervening mutations');
        }
        const hidden = state.mutationHistory.slice(end);
        state.mutationHistory = state.mutationHistory.slice(0, end);
        restoreCompoundInverse(state, record.inverse, record.written.length);
        for (const row of hidden) state.mutationHistory.push(row);
        access.publish(state);
        if (record.reindex) access.reindex(record.reindex);
        consumed.add(record);
        reverted += record.written.length;
      } else {
        // Rows the dispatcher itself writes (deleting a created entity journals
        // a DELETE_ENTITY) are not history; hidden selector rows are. Rows it
        // purges stay purged: a deleted entity's stash owns them until restore.
        const before = access.capture();
        const prior = Array.from(before.mutationHistory, row => row.id);
        const stash = last.type === 'DELETE_ENTITY' ? before.forgottenEntityOverlay.get(last.entityId) : undefined;
        const result: unknown = revertRaw(draft, last);
        if (result !== null && (typeof result === 'object' || typeof result === 'function')
          && 'then' in result && typeof result.then === 'function') {
          void Promise.resolve(result).catch(error => console.error('Discarded asynchronous undo failed', error));
          throw new TypeError('Undo dispatchers must be synchronous');
        }
        const state = access.capture();
        if (last.type === 'DELETE_ENTITY' && state.forgottenCreatedEntities.has(last.entityId)) {
          throw new Error(`Cannot undo the deletion of added entity #${last.entityId}: its record was not restored`);
        }
        // An undone selector still occupies its original undo checkpoint.
        state.mutationHistory = undoneHistory(state.mutationHistory, prior, last.id, stash);
        access.publish(state);
        reverted++;
      }
    }
    return reverted;
  });
  // A failed inverse publishes neither IFC changes nor ledger changes.
  for (const record of consumed) for (const id of record.written) map?.delete(id);
  return reverted;
}
