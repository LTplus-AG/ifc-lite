/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Replays the overlay rows a whole-set record journaled in `setOverlay`.
 * Copying an element writes a set and then adjusts its rows, so `newValue`
 * alone gives other values than the session had (#14584).
 */

import { QuantityType } from '@ifc-lite/data';
import { decodeNonFiniteNumbers, encodeNonFiniteNumbers } from './nonfinite-json.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { withOwnRows } from './stored-set-rows.js';
import { overlayProperty } from './overlay-property.js';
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
 * Both sides count in full or not at all: a row that `before` names and `after`
 * lost to a malformed value would otherwise delete the target's own edit. */
export function recordedSetOverlay(mutation: Mutation, kind: SetOverlaySnapshot['kind']): RecordedSetOverlay | null {
  const { setOverlay, psetName, type } = mutation;
  const read = (sides: Sides | undefined) => readSides(sides, kind, psetName, type.startsWith('CREATE'));
  // A record that was replayed before still says what the first session did.
  return read(setOverlay?.recorded) ?? read(setOverlay);
}

function readSides(recorded: Sides | undefined, kind: SetOverlaySnapshot['kind'], psetName: string | undefined, creation: boolean): RecordedSetOverlay | null {
  const read = (side: SetOverlaySnapshot | undefined) => {
    const known = readSetOverlay(side, kind, psetName);
    return known && withOwnRows(known);
  };
  const before = read(recorded?.before), after = before && read(recorded?.after);
  if (!recorded || !before || !after) return null;
  // Row keys start with the element's number, so both sides must name the same one.
  if (before.entityId !== after.entityId) return null;
  // No creation leaves nothing but a mask, which would hide a predefined set as well.
  if (creation && !after.created && after.masked && !before.masked) return null;
  const earlier = new Map<string, unknown>(before.entries);
  const unchanged = new Set(after.entries.filter(([key, row]) => earlier.has(key) && sameOverlayValue(plain(earlier.get(key)), plain(row)))
    .map(([key]) => key));
  return { before, after, unchanged, recorded };
}

/** What a replay reads of a side, whatever number its element has. */
const content = ({ entityId, setName, masked, created, entries }: SetOverlaySnapshot): unknown => plain([masked, created,
  entries.map(([key, row]) => [key.slice(`${entityId}:${setName}:`.length), row])]);

/** A row that names a record of the file the journal was written for. */
function namesRecord(row: PropertyMutation | QuantityMutation): boolean {
  return ('removedId' in row && row.removedId !== undefined) || ('removedIds' in row && row.removedIds !== undefined)
    || ('renamedFrom' in row && row.renamedFrom !== undefined);
}

/** A set the target added itself, with the rows a recorded edit writes: the same as if they
 * were edited one by one. `fresh` is the set to start from where the target shows none. */
function editedSet(own: SetOverlaySnapshot['created'], fresh: SetOverlaySnapshot['created'], written: Rows): SetOverlaySnapshot['created'] {
  const set = own ?? fresh;
  if (!set || !written.size) return own;
  const members = new Map<string, unknown>((!own ? [] : 'properties' in own ? own.properties : own.quantities).map(member => [member.name, member]));
  for (const [name, row] of written) {
    if (row.operation === 'DELETE') members.delete(name);
    else members.set(name, 'properties' in set ? overlayProperty(name, row as PropertyMutation) : quantityOf(name, row as QuantityMutation));
  }
  if (!members.size) return null;
  return { ...set, ['properties' in set ? 'properties' : 'quantities']: [...members.values()] } as SetOverlaySnapshot['created'];
}

const quantityOf = (name: string, { quantityType, value, unit }: QuantityMutation) => ({ name, type: quantityType ?? QuantityType.Count, value: value ?? 0, unit });

/** What a replay asks of its target. An adapter without the readers still gets every edit. */
export interface SetReplayTarget {
  restoreSetOverlay?(snapshot: SetOverlaySnapshot): void;
  getForEntity?(entityId: number): ReadonlyArray<{ name: string }>;
  getQuantitiesForEntity?(entityId: number): ReadonlyArray<{ name: string }>;
}

/**
 * Write a whole set with `write` and bring it to the recorded state. Only what the
 * recorded edit changed is applied: rows the target already had stay, and so do
 * its detached sets, because undoing a detach leaves it in recorded snapshots.
 */
export function replaySetOverlay(target: SetReplayTarget, mutation: Mutation, recorded: RecordedSetOverlay | null, write: () => unknown): void {
  // Only a creation that left no set needs to know whether the target shows one.
  const shown = recorded?.after.created !== null ? undefined
    : recorded.after.kind === 'property' ? target.getForEntity?.(mutation.entityId) : target.getQuantitiesForEntity?.(mutation.entityId);
  const listed = shown?.some(set => set.name === mutation.psetName) ?? false;
  const live = (write() as Mutation | null | undefined)?.setOverlay;
  if (!target.restoreSetOverlay || !recorded || !live) return;
  const { before, after, unchanged } = recorded;
  const { entityId, setName } = live.after;
  // A caller may have renumbered the record (a room exported as STEP).
  const from = `${after.entityId}:${setName}:`, to = `${entityId}:${setName}:`;
  const rekey = (key: string) => to + key.slice(from.length);
  const deletion = mutation.type.startsWith('DELETE');
  const start = deletion ? live.after : live.before;
  const own: Rows = new Map(live.after.entries);
  const had: Rows = new Map(start.entries);
  if (!deletion && (after.created || before.created)) {
    // Keep any drop or tombstone that `write()` applied when this record actually replaces `start.created` (#14667).
    for (const [key, prior] of had) {
      const afterWrite = own.get(key);
      if (!afterWrite) had.delete(key);
      else if (afterWrite.operation === 'DELETE' && prior.operation !== 'DELETE') had.set(key, afterWrite);
    }
  }
  const rows: Rows = new Map(had), edits: Rows = new Map();
  const localMembers = new Map<string, PropertyMutation>();
  const created = after.created && ('properties' in after.created ? after.created.properties : after.created.quantities);
  const members = new Set(created?.map(member => from + member.name));
  // The target's own rows first, then the recorded ones in their order.
  for (const [key] of [...before.entries, ...after.entries]) rows.delete(rekey(key));
  for (const [key, row] of after.entries) {
    const local = rekey(key), member = key.slice(from.length);
    // A row that is the same before and after may still be written: by a deletion, which
    // touches every row, or as a member of the created set, which a copy then adjusts.
    // Any other was left alone and is the target's own: another value, or none, as for
    // the rows of `Q:Extra` that earlier versions recorded for `Q` too.
    const leftAlone = unchanged.has(key) && !(deletion ? row.operation === 'DELETE' : members.has(key));
    const useLocal = !leftAlone && after.entityId !== entityId && namesRecord(row);
    const kept = leftAlone ? had.get(local) : useLocal ? own.get(local) : row;
    if (useLocal && kept?.operation === 'SET' && members.has(key)) localMembers.set(member, kept);
    if (kept) rows.set(local, kept);
    if (kept && !leftAlone) edits.set(member, kept);
  }
  const inheritedDeletedIds = !live.after.deletedRecordIds?.length && after.entityId === entityId && after.deletedRecordIds?.length
    ? { deletedRecordIds: after.deletedRecordIds } : {};
  const next = structuredClone({
    ...live.after,
    ...inheritedDeletedIds,
    masked: after.masked === before.masked ? live.after.masked : after.masked,
    created: after.created ?? (before.created ? null : editedSet(start.created, listed || deletion ? null : live.after.created, edits)),
    entries: [...rows],
  }) as SetOverlaySnapshot;
  // Renumbering discards file-specific rename origins. Use the selected row's units
  // without overwriting values adjusted after the copy or changing the recorded side (#15349).
  if (localMembers.size && next.kind === 'property' && next.created) {
    for (const member of next.created.properties) {
      const row = localMembers.get(member.name);
      if (!row) continue;
      const { unit, unitSiScale, unitSiOffset } = overlayProperty(member.name, row);
      if (unit === undefined) delete member.unit;
      else member.unit = unit;
      if (unitSiScale === undefined) delete member.unitSiScale;
      else member.unitSiScale = unitSiScale;
      if (unitSiOffset === undefined) delete member.unitSiOffset;
      else member.unitSiOffset = unitSiOffset;
    }
  }
  live.after = next; // Undo, redo and a further export read the same state.
  const { before: earlier, after: later } = recorded.recorded;
  // A large journal replayed onto new elements must not store every set twice.
  if (!sameOverlayValue(content(live.before), content(earlier)) || !sameOverlayValue(content(next), content(after))) {
    live.recorded = structuredClone({ before: earlier, after: later });
  }
  target.restoreSetOverlay(next);
}
