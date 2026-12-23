/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the overlay rows a whole-set record journaled in `setOverlay`.
 * Copying an element writes a set and then adjusts its rows, so `newValue`
 * alone gives other values than the session had (#14584).
 */

import { decodeNonFiniteNumbers, encodeNonFiniteNumbers } from './nonfinite-json.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { readSetOverlay } from './set-overlay-rows.js';
import type { Mutation, PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Rows = Map<string, PropertyMutation | QuantityMutation>;
type Sides = Record<'before' | 'after', SetOverlaySnapshot>;
/** With the keys of the rows that are the same before and after the recorded edit, and
 * both sides as they were recorded. */
type RecordedSetOverlay = Sides & { unchanged: Set<string>; recorded: Sides };

/** A recorded row as a change file gives it back, so that a journal replays the same from memory. */
const plain = (row: unknown): unknown => JSON.parse(JSON.stringify(row ?? null, encodeNonFiniteNumbers), decodeNonFiniteNumbers);

/** The recorded sides of a whole-set edit, or null for a record without usable
 * ones (hand-built, or older than #5965), which replays from its own fields.
 * Only `after` reaches the model, so only its rows are checked one by one. */
export function recordedSetOverlay(mutation: Mutation, kind: SetOverlaySnapshot['kind']): RecordedSetOverlay | null {
  const { setOverlay, psetName } = mutation;
  // A record that was replayed before still says what the first session did.
  return readSides(setOverlay?.recorded, kind, psetName) ?? readSides(setOverlay, kind, psetName);
}

function readSides(recorded: Sides | undefined, kind: SetOverlaySnapshot['kind'], psetName: string | undefined): RecordedSetOverlay | null {
  const before = readSetOverlay(recorded?.before, kind, psetName);
  const after = readSetOverlay(recorded?.after, kind, psetName, true);
  if (!recorded || !before || !after) return null;
  // `before` keeps no checked rows, so compare what was recorded. A malformed entry may be there.
  const [earlier, later] = [recorded.before, recorded.after]
    .map(side => new Map<unknown, unknown>((side.entries as unknown[]).filter((entry): entry is [unknown, unknown] => Array.isArray(entry))));
  const unchanged = new Set(after.entries.map(([key]) => key)
    .filter(key => earlier.has(key) && sameOverlayValue(plain(earlier.get(key)), plain(later.get(key)))));
  return { before, after, unchanged, recorded };
}

/** What a replay reads of a side, whatever number its element has. */
const content = ({ entityId, setName, masked, created, entries }: SetOverlaySnapshot): unknown => plain([masked, created,
  entries.map((entry: unknown) => Array.isArray(entry) ? [String(entry[0]).slice(`${entityId}:${setName}:`.length), entry[1]] : entry)]);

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
  const had: Rows = new Map(start.entries), rows: Rows = new Map(had);
  const created = after.created && ('properties' in after.created ? after.created.properties : after.created.quantities);
  const members = new Set(created?.map(member => from + member.name));
  // The target's own rows first, then the recorded ones in their order.
  for (const [key] of [...before.entries, ...after.entries]) rows.delete(rekey(key));
  for (const [key, row] of after.entries) {
    const target = rekey(key);
    // A row that is the same before and after may still be written: by a deletion, which
    // touches every row, or as a member of the created set, which a copy then adjusts.
    // Any other was left alone and is the target's own: another value, or none, as for
    // the rows of `Q:Extra` that earlier versions recorded for `Q` too.
    const leftAlone = unchanged.has(key) && !(deletion ? row.operation === 'DELETE' : members.has(key));
    const kept = leftAlone ? had.get(target) : after.entityId !== entityId && namesRecord(row) ? own.get(target) : row;
    if (kept) rows.set(target, kept);
  }
  const next = structuredClone({
    ...live.after,
    masked: after.masked === before.masked ? live.after.masked : after.masked,
    created: after.created ?? (before.created ? null : start.created),
    entries: [...rows],
  }) as SetOverlaySnapshot;
  live.after = next; // Undo, redo and a further export read the same state.
  const { before: earlier, after: later } = recorded.recorded;
  // A large journal replayed onto new elements must not store every set twice.
  if (!sameOverlayValue(content(live.before), content(earlier)) || !sameOverlayValue(content(next), content(after))) {
    live.recorded = structuredClone({ before: earlier, after: later });
  }
  restore(next);
}
