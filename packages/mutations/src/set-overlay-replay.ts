/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the overlay rows a whole-set record journaled in `setOverlay`.
 * Copying an element writes a set and then adjusts its rows, so `newValue`
 * alone gives other values than the session had (#14584).
 */

import type { Mutation, PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Rows = Map<string, PropertyMutation | QuantityMutation>;
type SetOverlay = NonNullable<Mutation['setOverlay']>;

function isSnapshot(value: unknown, kind: SetOverlaySnapshot['kind'], setName: string | undefined): value is SetOverlaySnapshot {
  if (!value || typeof value !== 'object') return false;
  const side = value as Partial<SetOverlaySnapshot>;
  if (side.kind !== kind || side.setName !== setName || !Number.isSafeInteger(side.entityId)
    || typeof side.masked !== 'boolean' || !Array.isArray(side.entries)) return false;
  const prefix = `${side.entityId}:${setName}:`;
  const created: unknown = side.created;
  const members: unknown = created && typeof created === 'object'
    ? Reflect.get(created, kind === 'property' ? 'properties' : 'quantities') : undefined;
  return (created === null || Array.isArray(members))
    && side.entries.every((entry: unknown) => Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].startsWith(prefix)
      && (entry[1]?.operation === 'SET' || entry[1]?.operation === 'DELETE'));
}

/** The recorded sides of a whole-set edit, or null for a record without usable
 * ones (hand-built, or older than #5965), which replays from its own fields. */
export function recordedSetOverlay(mutation: Mutation, kind: SetOverlaySnapshot['kind']): SetOverlay | null {
  const { setOverlay, psetName } = mutation;
  return setOverlay && isSnapshot(setOverlay.before, kind, psetName) && isSnapshot(setOverlay.after, kind, psetName)
    ? setOverlay : null;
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
  restore: ((snapshot: SetOverlaySnapshot) => void) | undefined, recorded: SetOverlay | null, written: unknown,
): void {
  const live = (written as Mutation | null | undefined)?.setOverlay;
  if (!restore || !recorded || !live) return;
  const { before, after } = recorded;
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
  const next = structuredClone({
    ...live.after,
    masked: after.masked || (start.masked && !before.masked) || (deletion && start.masked),
    created: after.created ?? (before.created ? null : start.created),
    entries: [...rows],
  }) as SetOverlaySnapshot;
  live.after = next; // Undo, redo and a further export read the same state.
  restore(next);
}
