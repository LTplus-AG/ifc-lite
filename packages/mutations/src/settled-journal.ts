/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Notices in the journal when an edit is undone or redone (#14640).
 *
 * The history is append-only. A host that undoes with `replayRecord` names the
 * record. Others undo with ordinary writes that are not recorded and do not say
 * what they revert. After every such write the edits
 * of the same scope (one attribute, the class, or one set of an element) are
 * compared with the overlay. An edit is undone, with all later ones, when the
 * overlay is back at the state before it. An undone edit is live again when the
 * overlay goes from the state before it to the state after it. For this every kind
 * of edit is reduced to the slots it wrote, with their state before and after.
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { historyBefore, historyForEntity, historyRow, liveHistoryAfter, replaceHistoryRow } from './indexed-mutation-history.js';
import { readPropertyMutation, readPropertyValue, type PropertyOverlayContext } from './property-overlay-ops.js';
import { statesUnit } from './quantity-explicit-unit.js';
import { readQuantitiesForEntity, type QuantityOverlayContext } from './quantity-overlay-ops.js';
import { attributeKey, quantityKey } from './types.js';
import type { Mutation, PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];

/** `none`: the overlay has no row, so the file's own value shows. */
type State = { row: 'none' | 'absent' } | { row: 'set'; value: unknown; detail?: unknown[] };
/** What a slot holds now; `shown` is the effective value behind a missing row. */
interface Slot { key: string; row(): State; shown?(): State }
/** `before` is undefined where the record does not know it. */
interface Edit { row: Mutation; writes: Write[] }
/** `file`: before it the file's own member showed, without a row. `rows`: the exact rows, where the record has them. */
interface Write { slot: Slot; before: State | undefined; after: State; file?: true; rows?: Record<'before' | 'after', State> }

/** `shown` and `quantities`: what was read before or after one write, since many edits ask for the same. */
type Overlay = PropertyOverlayContext & QuantityOverlayContext & EntityOverlayStateRefs & { shown?: Map<string, State>; quantities?: () => QuantitySet[] };

const NONE: State = { row: 'none' };
const ABSENT: State = { row: 'absent' };
const set = (value: unknown, ...detail: unknown[]): State => ({ row: 'set', value, detail });

function sameState(a: State, b: State, detail: boolean): boolean {
  if (a.row !== 'set' || b.row !== 'set') return a.row === b.row;
  return sameOverlayValue(a.value, b.value) && (!detail || sameOverlayValue(a.detail, b.detail));
}

/** Whether a state says more than the value: its type and unit. */
function knowsDetail(state: State): boolean { return state.row === 'set' && Boolean(state.detail?.length); }

function propertyState(row: PropertyMutation | undefined): State {
  if (!row) return NONE;
  return row.operation === 'DELETE' ? ABSENT : set(row.value ?? null, row.valueType, row.unit, row.dataType);
}

/** Whether an edit took away a unit that the file states. A quantity without one in the file is the same with and without the mark. */
function unitTaken(overlay: Overlay, entityId: number, setName: string, name: string, removed: boolean | undefined): boolean {
  return removed === true && statesUnit(findQuantityInBaseSets(overlay.getBaseQuantitiesForEntity(entityId), setName, name));
}

function quantityState(overlay: Overlay, entityId: number, setName: string, name: string, row: QuantityMutation | undefined): State {
  if (!row) return NONE;
  return row.operation === 'DELETE' ? ABSENT : set(row.value, row.quantityType, row.unit, unitTaken(overlay, entityId, setName, name, row.unitRemoved));
}

function memberSlot(overlay: Overlay, kind: Kind, entityId: number, setName: string, name: string): Slot {
  const once = (read: () => State) => () => {
    const state = overlay.shown?.get(name) ?? read();
    overlay.shown?.set(name, state);
    return state;
  };
  if (kind === 'property') return {
    key: name,
    row: () => propertyState(readPropertyMutation(overlay.propertyMutations, overlay.propertyTargets, entityId, setName, name)),
    shown: once(() => {
      const value = readPropertyValue(overlay, entityId, setName, name);
      return value === undefined ? ABSENT : set(value);
    }),
  };
  return {
    key: name,
    row: () => quantityState(overlay, entityId, setName, name, overlay.quantityMutations.get(quantityKey(entityId, setName, name))),
    shown: once(() => {
      const quantity = findQuantityInBaseSets(overlay.quantities?.() ?? readQuantitiesForEntity(overlay, entityId), setName, name);
      return quantity ? set(quantity.value) : ABSENT;
    }),
  };
}

/** Whether the set is masked, and which members the created set of its name has. */
function setState(masked: boolean, created: { properties: { name: string }[] } | { quantities: { name: string }[] } | null | undefined): State {
  const members = !created ? null : 'properties' in created ? created.properties : created.quantities;
  return set([masked, members && members.map(member => member.name)]);
}

/** A whole-set edit writes every row of its set, also those it leaves as they are, but none of `Q:Extra` when it is an edit of `Q`. */
function setWrites(overlay: Overlay, { before, after }: NonNullable<Mutation['setOverlay']>): Write[] {
  const { kind, entityId, setName } = after;
  const maskKey = `${entityId}:${setName}`;
  const own = { before: setState(before.masked, before.created), after: setState(after.masked, after.created) };
  const writes: Write[] = [{
    slot: {
      key: '\0set', // no member has this name
      row: () => kind === 'property'
        ? setState(overlay.deletedPsets.has(maskKey), overlay.newPsets.get(entityId)?.get(setName))
        : setState(overlay.deletedQsets.has(maskKey), overlay.newQsets.get(entityId)?.get(setName)),
    },
    ...own,
  }];
  const rows = (side: SetOverlaySnapshot): Map<string, State> => new Map(side.kind === 'property'
    ? side.entries.map(([key, row]) => [key, propertyState(row)])
    : side.entries.map(([key, row]) => [key, quantityState(overlay, entityId, setName, key.slice(maskKey.length + 1), row)]));
  const old = rows(before), next = rows(after);
  const others = new Set([...before.otherSets ?? [], ...after.otherSets ?? []].map(([key]) => key));
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    if (others.has(key)) continue;
    writes.push({
      slot: memberSlot(overlay, kind, entityId, setName, key.slice(maskKey.length + 1)),
      before: old.get(key) ?? NONE, after: next.get(key) ?? NONE,
    });
  }
  return writes;
}

function writesOf(overlay: Overlay, record: Mutation): Write[] {
  const { type, entityId, psetName, propName, attributeName, oldValue, newValue } = record;
  if (record.setOverlay) return setWrites(overlay, record.setOverlay);
  // An override's record names no earlier value when the file's own one showed.
  const earlier = oldValue === null || oldValue === undefined ? undefined : set(oldValue);
  if (type === 'UPDATE_ENTITY_TYPE') {
    const row = () => {
      const retype = overlay.typeMutations.get(entityId);
      return retype ? set(retype.newType, retype.predefinedType ?? null) : NONE;
    };
    return [{ slot: { key: '', row }, before: earlier, after: set(newValue, record.predefinedType ?? null) }];
  }
  if (attributeName !== undefined && (type === 'UPDATE_ATTRIBUTE' || type === 'UPDATE_POSITIONAL_ATTRIBUTE')) {
    const row = () => {
      const index = Number(attributeName.slice(1)), slots = overlay.positionalAttrMutations.get(entityId);
      if (type === 'UPDATE_POSITIONAL_ATTRIBUTE') return slots?.has(index) ? set(slots.get(index)) : NONE;
      const override = overlay.attributeMutations.get(attributeKey(entityId, attributeName));
      return override ? set(override.value) : NONE;
    };
    return [{ slot: { key: '', row }, before: earlier, after: set(newValue) }];
  }
  if (psetName === undefined || propName === undefined) return [];
  const kind = type.endsWith('_QUANTITY') ? 'quantity' : 'property';
  // A quantity that keeps the unit of the file has no unit in its row, though the record names it (#14755).
  // A deletion names the type and unit of what it deleted as its own.
  const deleted = type === 'DELETE_PROPERTY' && record.valueType !== undefined;
  const rows = record.rows, taken = (removed: boolean | undefined) => unitTaken(overlay, entityId, psetName, propName, removed);
  return [{
    slot: memberSlot(overlay, kind, entityId, psetName, propName),
    before: type.startsWith('CREATE') || (kind === 'quantity' && oldValue === null) ? ABSENT // only a deleted quantity has no old value
      : deleted ? set(oldValue ?? null, record.valueType, record.oldUnit === null ? undefined : record.unit, record.dataType)
      : record.oldValueType !== undefined ? set(oldValue ?? null, record.oldValueType, record.oldUnit ?? undefined, record.oldDataType)
        : record.oldQuantityType === undefined ? set(oldValue ?? null) : set(oldValue, record.oldQuantityType, record.oldUnitFromFile ? undefined : record.oldUnit ?? undefined, taken(record.oldUnitRemoved)),
    after: type.startsWith('DELETE') ? ABSENT
      : kind === 'quantity' ? set(newValue, record.quantityType, record.unitFromFile ? undefined : record.unit, taken(record.unitRemoved))
        : set(newValue ?? null, record.valueType, record.unit, record.dataType),
    file: record.oldFromFile,
    ...(rows && { rows: { before: propertyState(rows.before ?? undefined), after: propertyState(rows.after ?? undefined) } }),
  }];
}

function holds({ row, shown }: Slot, state: State, detail: boolean): boolean {
  const now = row();
  // Only a set row says everything; behind any other one the file may show.
  return sameState(state, now, detail)
    || (now.row !== 'set' && state.row !== 'none' && !detail && shown !== undefined && sameState(state, shown(), false));
}

/** What an edit belongs to, or null for one that is not undone by an unrecorded
 * write: elements and detached sets, whose state the overlay always tells. */
export type JournalScope = readonly [kind: 'property' | 'quantity' | 'attribute' | 'type', name: string, member?: string];

function scopeOf({ type, psetName, attributeName }: Mutation): JournalScope | null {
  if (type.startsWith('DETACH')) return null;
  if (type === 'UPDATE_ENTITY_TYPE') return ['type', ''];
  if (type === 'UPDATE_ATTRIBUTE' || type === 'UPDATE_POSITIONAL_ATTRIBUTE') return ['attribute', attributeName ?? ''];
  return psetName === undefined ? null : [type.includes('QUANTITY') ? 'quantity' : 'property', psetName];
}

/** Put back a whole set. A snapshot that a record itself stores names that record, so no values are compared: its `before` undoes a
 * live one, its `after` redoes an undone one. Whoever changes and restores the `after` of a live record, as a copy does, completes that edit. */
export function restoreSetRecorded(context: () => Overlay, snapshot: SetOverlaySnapshot, write: () => void, replaying: Replaying): void {
  if (replaying.id !== null) return write();
  const { entityId, kind, setName } = snapshot;
  const row = historyForEntity(context().mutationHistory, entityId).find(({ setOverlay, undone }) => setOverlay?.after === snapshot || (!undone && setOverlay?.before === snapshot));
  const completes = row?.setOverlay?.after === snapshot && !row.undone;
  if (row && !completes) return replayRecorded(context, row, row.undone ? 'redo' : 'undo', write, replaying);
  return writeUnrecorded(context, entityId, [kind, setName], write, completes ? 'completes' : undefined);
}

function inScope(row: Mutation, [kind, name]: JournalScope): boolean {
  const scope = scopeOf(row);
  return scope !== null && scope[0] === kind && scope[1] === name;
}

function recordsOf(overlay: Overlay, entityId: number, scope: JournalScope): Mutation[] {
  return historyForEntity(overlay.mutationHistory, entityId).filter(row => inScope(row, scope));
}

function setMark(history: Mutation[], { undone: _, ...row }: Mutation, undone: boolean): void {
  replaceHistoryRow(history, undone ? { ...row, undone: true } : row);
}

/** Whether an edit that left `after` can have been in effect when `next` was recorded, as far as that record knows. */
function precedes(after: State, { before, rows, file }: Write): boolean {
  if (rows) return sameState(after, rows.before, true);
  if (!before || after.row === 'none') return !before || file === true || before.row !== 'set';
  return !file && sameState(after, before, false);
}

/** Mark the undone edits that show again, given the edits that an undo may have brought back, newest first:
 * for every member the newest that fits, unless a later edit of it is still in effect. An edit that such a
 * later one was not recorded after had been undone before it, and stays undone. So do all before one that `hides` them. */
function markShownAgain(overlay: Overlay, edits: Iterable<Mutation>, concerned: (row: Mutation) => boolean, single: boolean, hides?: (row: Mutation) => boolean): void {
  const settled = new Map<string, Write>();
  for (const row of edits) {
    if (hides?.(row)) return;
    if (!concerned(row)) continue;
    const writes = writesOf(overlay, row);
    if (row.undone) {
      const open = writes.filter(({ slot }) => !settled.has(slot.key));
      if (!open.length || !open.every(({ slot, after }) => sameState(after, slot.row(), true))) continue;
      // What an edit left as it was does not tell whether it is in effect.
      if (open.every(({ before, after }) => before && sameState(before, after, true))) continue;
      if (!writes.every(({ slot, after }) => { const next = settled.get(slot.key); return !next || precedes(after, next); })) continue;
      setMark(overlay.mutationHistory, row, false);
    }
    if (single || row.setOverlay) return; // a whole-set edit wrote every member
    for (const write of writes) settled.set(write.slot.key, write);
  }
}

/** The record whose undo or redo is being written: its writes are not compared with the journal. */
export interface Replaying { id: string | null; readonly revision: () => number }

/** Run the writes that undo or redo `record`, and mark it if they wrote anything. In the order of an undo stack the
 * journal then replays to the state of the session. Known limit: when a single value is undone or redone out of
 * order around a deletion of its whole set, the replay can differ in the unit, the type or the order of a member,
 * or show a member that the session does not. */
export function replayRecorded<T>(
  context: () => Overlay, record: Mutation, direction: 'undo' | 'redo', write: () => T, replaying: Replaying,
): T {
  if (replaying.id === record.id) return write();
  if (replaying.id !== null) throw new Error('replayRecord undoes or redoes one record at a time: it cannot name a second one inside `write`.');
  const scope = scopeOf(record), undo = direction === 'undo';
  /** The row that the journal has for the record now. */
  const known = () => {
    const row = historyRow(context().mutationHistory, record.id);
    return row && row.entityId === record.entityId && scope && inScope(row, scope) ? row : undefined;
  };
  if (!scope || !known()) return write();
  const revision = replaying.revision();
  let result: T;
  replaying.id = record.id;
  try { result = write(); } finally { replaying.id = null; }
  if (replaying.revision() === revision) return result; // refused, or nothing to do
  const overlay = context(), { mutationHistory: history } = overlay, row = known();
  if (!row) return result;
  setMark(history, row, undo);
  // Out of order, the write also replaced what later edits of the same value had written.
  const covered = (other: Mutation) => inScope(other, scope)
    && (record.setOverlay !== undefined || (!other.setOverlay && other.propName === record.propName));
  for (const later of liveHistoryAfter(history, row)) if (covered(later)) setMark(history, later, true);
  // A single value shows again what the last edit of the whole set in effect wrote for it, not what was before that edit.
  const hides = (other: Mutation) => other.setOverlay !== undefined && !other.undone && inScope(other, scope)
    && writesOf(overlay, other).some(({ slot }) => slot.key === record.propName);
  if (undo) markShownAgain(overlay, historyBefore(history, row), covered, !record.setOverlay, record.setOverlay ? undefined : hides);
  return result;
}

/** Run a write that is not recorded, and mark the edits it undoes or redoes. One that `forgets` removes all rows of the set, one that
 * `completes` puts back the state after an edit of the whole set that is in effect, so only later edits of its members can be undone. */
export function writeUnrecorded<T>(context: () => Overlay, entityId: number, scope: JournalScope, write: () => T, special?: 'forgets' | 'completes'): T {
  const [kind, , member] = scope, current = context(), shown = new Map<string, State>();
  let base: PropertySet[] | undefined, quantities: QuantitySet[] | undefined, baseQuantities: QuantitySet[] | undefined;
  const overlay: Overlay = { ...current, shown,
    getBasePropertiesForEntity: id => base ??= current.getBasePropertiesForEntity(id),
    getBaseQuantitiesForEntity: id => baseQuantities ??= current.getBaseQuantitiesForEntity(id), quantities: () => quantities ??= readQuantitiesForEntity(current, entityId) };
  const edits = recordsOf(overlay, entityId, scope).map((row): Edit => ({ row, writes: writesOf(overlay, row) }));
  if (!edits.length) return write();

  const single = kind === 'attribute' || kind === 'type';
  /** The edits with `undone` as given that this write can undo or redo, newest first. A write of one
   * member concerns the edits of that member, a write of the whole set those of the whole set. */
  const candidates = (undone: boolean) => {
    const found: Edit[] = [];
    for (const edit of [...edits].reverse()) {
      const whole = edit.row.setOverlay !== undefined;
      const concerned = single || (member === undefined ? whole : edit.writes.some(({ slot }) => slot.key === member));
      if (concerned && Boolean(edit.row.undone) === undone) found.push(edit);
      // What an edit that is still live wrote covers the edits before it. For an undo of the whole set, the state after it tells.
      if (!edit.row.undone && (undone ? concerned || whole || member === undefined : whole && member !== undefined)) break;
    }
    return found;
  };
  /** Whether the overlay is at that side of an edit, as exactly as the record knows it. */
  const at = (side: 'before' | 'after', { writes }: Edit, byValue = false) => writes.every(write => {
    const state = write[side];
    if (write.rows && sameState(write.rows[side], write.slot.row(), true)) return true;
    return !state || (side === 'before' && write.file && write.slot.row().row === 'none') || holds(write.slot, state, !byValue && knowsDetail(state));
  });
  // Only from the state before it can an edit be redone, and the oldest one first.
  const redoable = special === 'completes' ? [] : candidates(true).filter(edit => at('before', edit)).reverse();
  const result = write();
  shown.clear();
  base = quantities = baseQuantities = undefined;

  const mark = (rows: Edit[], undone: boolean) => {
    for (const { row } of rows) setMark(overlay.mutationHistory, row, undone);
    return result;
  };
  // Without its rows, only the deletion of the file's set is left of the edits of a set.
  if (special === 'forgets') return mark(edits.filter(({ row }) => !row.undone && row.type !== 'DELETE_QUANTITY_SET'), true);
  /** A whole set that is put back as it was between two edits of single members: for each member, the newest edit
   * whose earlier state shows again is undone, with all later ones. The newest that fits again is redone. */
  const settleMembers = (): T => {
    const later: Edit[] = []; // than the last edit of the whole set, newest first
    for (const edit of [...edits].reverse()) {
      if (edit.row.undone) continue;
      if (edit.row.setOverlay) break;
      later.push(edit);
    }
    for (const name of new Set(later.flatMap(({ writes }) => writes.map(({ slot }) => slot.key)))) {
      const own = later.filter(({ writes }) => writes.some(({ slot }) => slot.key === name));
      if (at('after', own[0])) continue;
      const exact = own.findIndex(edit => at('before', edit));
      mark(own.slice(0, (exact >= 0 ? exact : own.findIndex(edit => at('before', edit, true))) + 1), true);
    }
    markShownAgain(overlay, recordsOf(overlay, entityId, scope).reverse(), row => !row.undone || !row.setOverlay, false);
    return result;
  };
  if (special === 'completes') return settleMembers();
  const live = candidates(false);
  // Without its override row, an attribute or class shows the file again.
  if (single && edits[0].writes[0].slot.row().row === 'none') return mark(live, true);
  const touches = ({ writes }: Edit) => single || member === undefined || writes.some(({ slot }) => slot.key === member);
  // Back at the state before an edit, that edit and all later ones are undone.
  const undo = (edit: Edit) => mark(edits.slice(edits.indexOf(edit)).filter(later => !later.row.undone && touches(later)), true);
  const reverted = live.filter(edit => edit.writes.every(({ before }) => before) && at('before', edit));
  // An edit that changed nothing, or perhaps only a unit or type, looks reverted at any time.
  const certain = reverted.find(({ writes }) => writes.some(({ before, after }) => before && !sameState(before, after, knowsDetail(before))));
  // The redo of a single property may leave out its unit.
  const redone = redoable.find(edit => at('after', edit)) ?? redoable.find(edit => !edit.row.setOverlay && at('after', edit, true));
  // The write can look like an undo and like a redo. Then the one that takes a single step is meant.
  const newest = [...edits].reverse().find(edit => !edit.row.undone && touches(edit));
  if (certain && (!redone || certain === newest)) return undo(certain);
  if (redone) return mark([redone], false);
  if (reverted.length) return undo(reverted[0]);
  // A host may put back only the value, with the type or unit of the edit.
  const valued = live.find(edit => at('before', edit, true) && edit.writes.every(({ before }) => before)
    && edit.writes.some(({ before, after }) => before && !sameState(before, after, false)));
  if (valued) return undo(valued);
  if (!single && member === undefined) return settleMembers();
  // An override's record may not know what it replaced: the edit before it does, or it was the file's own value.
  const [top, previous] = single ? live : [];
  return top && !top.writes[0].before && !at('after', top, true) && (!previous || at('after', previous, true)) ? undo(top) : result;
}

/** Mark the deletions of an element that is back in the model. */
export function markRestored(history: Mutation[], entityId: number): void {
  for (const row of historyForEntity(history, entityId)) {
    if (row.type === 'DELETE_ENTITY' && !row.undone) replaceHistoryRow(history, { ...row, undone: true });
  }
}

/** The records that a replay applies: all but the undone ones. A rename is a removal and a write per element, and
 * undone on that element only when both are: with one of them taken back, the renamed property still has its source. */
export function recordsInEffect(rows: Mutation[]): Mutation[] {
  const pairOf = ({ renamedPath, entityId }: Mutation) => renamedPath && `${entityId}:${renamedPath.operation}`;
  const live = new Set(rows.map(row => row.undone ? undefined : pairOf(row)));
  live.delete(undefined);
  return rows.filter(row => !row.undone || live.has(pairOf(row))).map(row => {
    if (!row.undone && !row.rows) return row;
    const { undone: _, rows: _rows, ...edit } = row; // A replay writes its own rows.
    return edit;
  });
}

/** The records an exported journal lists: those in effect, without the
 * deletion of an element that is not deleted or never was in the file. */
export function journalToExport(rows: Mutation[], { tombstones, forgottenCreatedEntities }: EntityOverlayStateRefs): Mutation[] {
  return recordsInEffect(rows).filter(row => row.type !== 'DELETE_ENTITY'
    || (tombstones.has(row.entityId) && !forgottenCreatedEntities.has(row.entityId)));
}
