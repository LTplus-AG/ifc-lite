/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the overlay rows a whole-set record journaled in `setOverlay`.
 * Copying an element writes a set and then adjusts its rows, so `newValue`
 * alone gives other values than the session had (#14584).
 */

import { sameOverlayValue } from './overlay-value-equality.js';
import { readSetOverlay } from './set-overlay-rows.js';
import type { Mutation, PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Rows = Map<string, PropertyMutation | QuantityMutation>;
type SetOverlay = NonNullable<Mutation['setOverlay']>;
/** The rows a recorded edit changed on each side, and the keys of those it left as they were. */
type RecordedSetOverlay = SetOverlay & { unchanged: string[] };

/** The recorded sides of a whole-set edit, or null for a record without usable
 * ones (hand-built, or older than #5965), which replays from its own fields.
 * Only `after` reaches the model, so only its rows are checked one by one. */
export function recordedSetOverlay(mutation: Mutation, kind: SetOverlaySnapshot['kind']): RecordedSetOverlay | null {
  const { setOverlay, psetName } = mutation;
  const before = readSetOverlay(setOverlay?.before, kind, psetName);
  const after = readSetOverlay(setOverlay?.after, kind, psetName, true);
  if (!before || !after) return null;
  // Compared as recorded, because `before` keeps no checked rows. Either side may hold a malformed entry.
  const [earlier, later] = [setOverlay!.before, setOverlay!.after]
    .map(side => new Map<unknown, unknown>((side.entries as unknown[]).filter((entry): entry is [unknown, unknown] => Array.isArray(entry))));
  const unchanged = new Set(before.entries.map(([key]) => key)
    .filter(key => later.has(key) && sameOverlayValue(earlier.get(key), later.get(key))));
  for (const side of [before, after]) side.entries = side.entries.filter(([key]) => !unchanged.has(key)) as typeof side.entries;
  return { before, after, unchanged: [...unchanged] };
}

/** A row that names a record of the file the journal was written for. */
function namesRecord(row: PropertyMutation | QuantityMutation): boolean {
  return ('removedId' in row && row.removedId !== undefined) || ('removedIds' in row && row.removedIds !== undefined)
    || ('renamedFrom' in row && row.renamedFrom !== undefined);
}

/**
 * Bring the set that `written` just wrote to the recorded state. Only what the
 * recorded edit changed is applied: rows the target already had stay, and so do
 * its detached sets, because undoing a detach leaves it in recorded snapshots.
 */
export function replaySetOverlay(
  restore: ((snapshot: SetOverlaySnapshot) => void) | undefined, recorded: RecordedSetOverlay | null, written: unknown,
): void {
  const live = (written as Mutation | null | undefined)?.setOverlay;
  if (!restore || !recorded || !live) return;
  const { before, after, unchanged } = recorded;
  const { entityId, setName } = live.after;
  // A caller may have renumbered the record (a room exported as STEP).
  const from = `${after.entityId}:${setName}:`, to = `${entityId}:${setName}:`;
  const rekey = (key: string) => to + key.slice(from.length);
  const deletion = (written as Mutation).type.startsWith('DELETE');
  const start = deletion ? live.after : live.before;
  const own: Rows = new Map(live.after.entries);
  const rows: Rows = new Map(start.entries);
  for (const [key] of before.entries) rows.delete(rekey(key));
  for (const [key, row] of after.entries) {
    const target = rekey(key);
    const kept = after.entityId !== entityId && namesRecord(row) ? own.get(target) : row;
    if (kept) rows.set(target, kept);
  }
  // A row the edit left alone is what the replayed write gives here: the target may
  // have another value, or none, as for the rows of `Q:Extra` that earlier versions
  // recorded for `Q` too.
  for (const key of unchanged) {
    const row = own.get(rekey(key));
    if (row) rows.set(rekey(key), row);
  }
  const next = structuredClone({
    ...live.after,
    masked: after.masked === before.masked ? live.after.masked : after.masked,
    created: after.created ?? (before.created ? null : start.created),
    entries: [...rows],
  }) as SetOverlaySnapshot;
  live.after = next; // Undo, redo and a further export read the same state.
  restore(next);
}
