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
import { keepDeletion } from './blind-property-edits.js';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { historyBefore, historyForEntity, historyForMember, historyRow, liveHistoryAfter, replaceHistoryRow } from './indexed-mutation-history.js';
import { withLaterSets } from './later-sets.js';
import { effectiveNamedScale, validatePropertyUnitMarks } from './property-replay.js';
import { carriedByName, namedChoice, reconcilePredefinedRemoval, replacedChoice, restoreCarriedChoice } from './predefined-type.js';
import { readQuantitiesForEntity } from './quantity-overlay-ops.js';
import { holds, knowsDetail, precedes, sameState, writesOf, type Overlay, type State, type Write } from './settled-journal-slots.js';
import { attributeKey, type Mutation, type SetOverlaySnapshot } from './types.js';

/** `before` is undefined where the record does not know it. */
interface Edit { row: Mutation; writes: Write[] }

/** What an edit belongs to, or null for one that is not undone by an unrecorded
 * write: elements and detached sets, whose state the overlay always tells. */
export type JournalScope = readonly [kind: 'property' | 'quantity' | 'attribute' | 'type', name: string, member?: string];

function attributeScope(name: string, layout: readonly string[] | undefined): JournalScope {
  const index = layout?.indexOf(name) ?? -1;
  return ['attribute', index < 0 ? name : `@${index}`];
}

function scopeOf({ type, psetName, attributeName }: Mutation, layout?: readonly string[]): JournalScope | null {
  if (type.startsWith('DETACH')) return null;
  if (type === 'UPDATE_ENTITY_TYPE') return ['type', ''];
  if (type === 'UPDATE_ATTRIBUTE' || type === 'UPDATE_POSITIONAL_ATTRIBUTE') return attributeScope(attributeName ?? '', layout);
  return psetName === undefined ? null : [type.includes('QUANTITY') ? 'quantity' : 'property', psetName];
}

/** Put back a whole set. A snapshot that a record itself stores names that record, so no values are compared: its `before` undoes a
 * live one, its `after` redoes an undone one. Whoever changes and restores the `after` of a live record, as a copy does, completes that edit. */
export function restoreSetRecorded(
  journal: () => Mutation[], context: () => Overlay, snapshot: SetOverlaySnapshot, write: () => void, replaying: Replaying,
): void {
  if (replaying.id !== null) return write();
  const { entityId, kind, setName } = snapshot;
  const row = historyForEntity(journal(), entityId).find(({ setOverlay, undone }) => setOverlay?.after === snapshot || (!undone && setOverlay?.before === snapshot));
  const completes = row?.setOverlay?.after === snapshot && !row.undone;
  if (row && !completes) return replayRecorded(journal, context, row, row.undone ? 'redo' : 'undo', write, replaying);
  return writeUnrecorded(context, entityId, [kind, setName], write, completes ? 'completes' : undefined);
}

function inScope(row: Mutation, [kind, name]: JournalScope, layout?: readonly string[]): boolean {
  const scope = scopeOf(row, layout);
  return scope !== null && scope[0] === kind && scope[1] === name;
}

/** How an attribute edit of the element reads for the class it has now. Other edits read as they are. */
function readAsNow(history: Mutation[], entityId: number, kind: JournalScope[0] | undefined): (row: Mutation) => Mutation {
  return kind === 'attribute' ? carriedByName(historyForEntity(history, entityId)) : row => row;
}

/** The edits that an unrecorded write in `scope` can undo or redo. A write of one member leaves out
 * the edits of other single members, so that undoing many of one set compares only its own. */
function recordsOf(history: Mutation[], entityId: number, scope: JournalScope, forgets: boolean, layout?: readonly string[]): Mutation[] {
  const [, name, member] = scope;
  const rows = member === undefined || forgets ? historyForEntity(history, entityId) : historyForMember(history, entityId, name, member);
  const asNow = readAsNow(history, entityId, scope[0]);
  return rows.filter(row => inScope(asNow(row), scope, layout));
}

function setMark(history: Mutation[], row: Mutation, undone: boolean): void {
  if (undone) return replaceHistoryRow(history, { ...row, undone: true });
  const { undone: _, ...live } = row;
  replaceHistoryRow(history, live);
}

/** Mark the undone edits that show again, given the edits that an undo may have brought back, newest first:
 * for every member the newest that fits, unless a later edit of it is still in effect. An edit that such a
 * later one was not recorded after had been undone before it, and stays undone. So do all before one that `hides` them. */
function markShownAgain(
  context: () => Overlay, edits: Iterable<Mutation>, concerned: (row: Mutation) => boolean, single: boolean,
  hides?: (row: Mutation, overlay: () => Overlay) => boolean,
): void {
  const settled = new Map<string, Write>();
  let overlay: Overlay | undefined;
  const current = () => overlay ??= context();
  for (const row of edits) {
    if (hides?.(row, current)) return;
    if (!concerned(row)) continue;
    const state = current(), writes = writesOf(state, row);
    if (row.undone) {
      const open = writes.filter(({ slot }) => !settled.has(slot.key));
      if (!open.length || !open.every(({ slot, after }) => sameState(after, slot.row(), true))) continue;
      // What an edit left as it was does not tell whether it is in effect.
      if (open.every(({ before, after }) => before && sameState(before, after, true))) continue;
      if (!writes.every(({ slot, after }) => { const next = settled.get(slot.key); return !next || precedes(after, next); })) continue;
      setMark(state.mutationHistory, row, false);
    }
    if (single || row.setOverlay) return; // a whole-set edit wrote every member
    for (const write of writes) settled.set(write.slot.key, write);
  }
}

/** The record whose undo or redo is being written: its writes are not compared with the journal. */
export interface Replaying {
  undo?: Mutation;
  redoDelete?: Mutation;
  readonly hasPropertyBase: () => boolean;
  id: string | null;
  readonly revision: () => number;
  attributeLayout(entityId: number): readonly string[] | undefined;
}

/** Run the writes that undo or redo `record`, and mark it if they wrote anything. In the order of an undo stack the
 * journal then replays to the state of the session. Known limit: when a single value is undone or redone out of
 * order around a deletion of its whole set, the replay can differ in the unit, the type or the order of a member,
 * or show a member that the session does not. `context` is built only when an earlier edit may show again: an undo
 * of many edits asks for each of them (#15033). */
export function replayRecorded<T>(
  journal: () => Mutation[], context: () => Overlay, record: Mutation, direction: 'undo' | 'redo', write: (known?: boolean) => T, replaying: Replaying,
): T {
  const result = settleReplay(journal, context, record, direction, write, replaying);
  if (direction === 'undo' && replaying.id === null && scopeOf(record)?.[0] === 'property'
    && (!replaying.hasPropertyBase() || record.type === 'CREATE_PROPERTY')) keepDeletion(journal(), context, record, record);
  return result;
}

function settleReplay<T>(
  journal: () => Mutation[], context: () => Overlay, record: Mutation, direction: 'undo' | 'redo', write: (known?: boolean) => T, replaying: Replaying,
): T {
  if (replaying.id === record.id) return write(true);
  if (replaying.id !== null) throw new Error('replayRecord undoes or redoes one record at a time: it cannot name a second one inside `write`.');
  const original = scopeOf(record);
  const layout = original?.[0] === 'attribute' ? replaying.attributeLayout(record.entityId) : undefined;
  const asNow = readAsNow(journal(), record.entityId, original?.[0]);
  const scope = layout ? scopeOf(asNow(record), layout) : original;
  const undo = direction === 'undo';
  if (!scope) return write(false);
  /** The row that the journal has for the record now. */
  const known = (checked = record) => {
    const row = historyRow(journal(), record.id);
    return row === checked || (row && row.entityId === record.entityId && inScope(asNow(row), scope, layout)) ? row : undefined;
  };
  const before = known();
  if (!before) return write(false);
  const choice = replacedChoice(record), shown = choice ? namedChoice(context(), record.entityId) : undefined;
  const revision = replaying.revision();
  let result: T;
  replaying.id = record.id;
  if (undo) replaying.undo = before;
  // A redo restores a retained deletion only when the matching deleteProperty actually runs (#14977).
  else if (record.type === 'DELETE_PROPERTY' && !record.rows && !replaying.hasPropertyBase()) replaying.redoDelete = record;
  try {
    result = write(true);
  } finally {
    replaying.id = null;
    replaying.undo = undefined;
    replaying.redoDelete = undefined;
  }
  if (replaying.revision() === revision) return result; // refused, or nothing to do
  const history = journal(), row = known(before);
  if (!row) return result;
  setMark(history, row, undo);
  // Out of order, the write also replaced what later edits of the same value had written.
  const covered = (other: Mutation) => inScope(asNow(other), scope, layout)
    && (record.setOverlay !== undefined || (!other.setOverlay && other.propName === record.propName));
  for (const later of liveHistoryAfter(history, row)) if (covered(later)) setMark(history, later, true);
  // A host can go through another class on its way back, which moves a slot edit. The journal has all of them (#15380).
  if (choice) reconcilePredefinedRemoval(context(), record.entityId, shown);
  // A single value shows again what the last edit of the whole set in effect wrote for it, not what was before that edit.
  const hides = (other: Mutation, overlay: () => Overlay) => other.setOverlay !== undefined && !other.undone && inScope(other, scope, layout)
    && writesOf(overlay(), other).some(({ slot }) => slot.key === record.propName);
  if (undo) markShownAgain(context, historyBefore(history, row), covered, !record.setOverlay, record.setOverlay ? undefined : hides);
  return result;
}

/** Run a write that is not recorded, and mark the edits it undoes or redoes. One that `forgets` removes all rows of the set, one that
 * `completes` puts back the state after an edit of the whole set that is in effect, so only later edits of its members can be undone. */
export function writeUnrecorded<T>(context: () => Overlay, entityId: number, scope: JournalScope, write: () => T, special?: 'forgets' | 'completes' | 'explicit-retype'): T {
  const [kind, name, member] = scope, shown = new Map<string, State>();
  /** An edit of one member is one of the sets that show: not of those deleted before (`later-sets.ts`). */
  const shownNow = () => kind === 'property' && member !== undefined ? withLaterSets(context(), entityId, name) : context();
  const current = shownNow(), since = current.later?.get(name)?.since;
  const layout = kind === 'attribute' ? current.attributeLayout(entityId) : undefined;
  const target = layout ? attributeScope(name, layout) : scope;
  const isPredefinedAttr = kind === 'attribute'
    && (name === 'PredefinedType' || (name.startsWith('@') && layout?.[Number(name.slice(1))] === 'PredefinedType'));
  const hadNamed = isPredefinedAttr && current.attributeMutations.has(attributeKey(entityId, 'PredefinedType'));
  const recorded = recordsOf(current.mutationHistory, entityId, target, special === 'forgets', layout);
  const rows = since ? recorded.slice(recorded.findIndex(({ id }) => id === since.id) + 1) : recorded;
  const whole = rows.some(row => row.setOverlay !== undefined);
  let base: PropertySet[] | undefined, quantities: QuantitySet[] | undefined, baseQuantities: QuantitySet[] | undefined;
  const overlay: Overlay = { ...current, shown,
    getBasePropertiesForEntity: id => base ??= current.getBasePropertiesForEntity(id),
    getBaseQuantitiesForEntity: id => baseQuantities ??= current.getBaseQuantitiesForEntity(id), quantities: () => whole ? quantities ??= readQuantitiesForEntity(current, entityId) : undefined };
  const asNow = readAsNow(current.mutationHistory, entityId, kind);
  const edits = rows.map((row): Edit => ({ row, writes: writesOf(overlay, asNow(row)) }));
  if (!edits.length) {
    const result = write();
    if (hadNamed && name === 'PredefinedType' && !current.attributeMutations.has(attributeKey(entityId, name))) restoreCarriedChoice(current, entityId);
    return result;
  }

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
  if (since) ({ propertyMutations: overlay.propertyMutations, propertyKeysByEntity: overlay.propertyKeysByEntity } = shownNow());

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
    markShownAgain(() => overlay, recordsOf(overlay.mutationHistory, entityId, target, false, layout).reverse(), row => !row.undone || !row.setOverlay, false);
    return result;
  };
  if (special === 'completes') return settleMembers();
  const live = candidates(false);
  if (single && edits[0].writes[0].slot.row().row === 'none') {
    const marked = mark(live, true);
    if (kind === 'type' || (isPredefinedAttr && live.length)) reconcilePredefinedRemoval(current, entityId);
    else if (hadNamed) restoreCarriedChoice(current, entityId);
    return marked;
  }
  const touches = ({ writes }: Edit) => single || member === undefined || writes.some(({ slot }) => slot.key === member);
  // Back at the state before an edit, that edit and all later ones are undone.
  const undo = (edit: Edit) => {
    const marked = mark(edits.slice(edits.indexOf(edit)).filter(later => !later.row.undone && touches(later)), true);
    // A host undoing a retype with just the previous class cannot name the
    // PredefinedType it displaced. Restore both slots once the undo is known.
    if ((kind === 'type' || isPredefinedAttr) && edit.row.predefinedBefore) {
      reconcilePredefinedRemoval(current, entityId);
    }
    return marked;
  };
  const reverted = live.filter(edit => edit.writes.every(({ before }) => before) && at('before', edit));
  // An edit that changed nothing, or perhaps only a unit or type, looks reverted at any time.
  const certain = reverted.find(({ writes }) => writes.some(({ before, after }) => before && !sameState(before, after, knowsDetail(before))));
  // A host can return to the original class either by undoing a retype
  // or by redoing a later one. Only the latter writes its explicit choice.
  const exactRedo = redoable.find(edit => at('after', edit));
  if (special === 'explicit-retype' && exactRedo?.row.predefinedBefore) return mark([exactRedo], false);
  // The redo of a single property may leave out its unit.
  const redone = exactRedo ?? redoable.find(edit => !edit.row.setOverlay && at('after', edit, true));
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

/** Only a member supplied by a whole-set write or move needs a subsequent deletion.
 * Resetting an independent edit still undoes that edit, even in an implicitly created set. */
export function createdWithMember(overlay: Overlay, id: number, name: string, member: string, moved = false): boolean {
  const set = overlay.newPsets.get(id)?.get(name);
  if (!set) return false;
  const supplied = moved || historyForMember(overlay.mutationHistory, id, name, member).some(row => {
    const after = row.setOverlay?.after;
    if (row.undone || row.type !== 'CREATE_PROPERTY_SET' || after?.kind !== 'property' || !after.created) return false;
    return after.created.globalId === set.globalId && after.created.properties.some(p => p.name === member);
  });
  if (!supplied) return false;
  // Resetting an override reveals the file member unless a whole-set deletion still masks it (#14668).
  return overlay.deletedPsets.has(`${id}:${name}`) || !overlay.getBasePropertiesForEntity(id, key => key === name)
    .some(base => !base.predefined && base.name === name && base.properties.some(prop => prop.name === member));
}

/** The records that a replay applies: all but the undone ones. A rename is a removal and a write per element, and
 * undone on that element only when both are: with one of them taken back, the renamed property still has its source. */
export function recordsInEffect(rows: Mutation[]): Mutation[] {
  const pairOf = ({ renamedPath, entityId }: Mutation) => renamedPath && `${entityId}:${renamedPath.operation}`;
  const live = new Set(rows.map(row => row.undone ? undefined : pairOf(row)));
  live.delete(undefined);
  return rows.filter(row => !row.undone || live.has(pairOf(row))).map(row => {
    // Earlier list candidates belong to snapshot Undo. Log replay rebuilds
    // them from the active rows in order.
    if ('earlierLists' in row) {
      const { earlierLists: _earlier, ...edit } = row;
      row = edit;
    }
    if (!row.undone && !row.rows) return row;
    validatePropertyUnitMarks(row);
    const scale = effectiveNamedScale(row);
    const { undone: _, rows: _rows, ...edit } = row; // A replay writes its own rows.
    return scale ? { ...edit, ...scale } : edit;
  });
}

/** The records an exported journal lists: those in effect, without the
 * deletion of an element that is not deleted or never was in the file. */
export function journalToExport(rows: Mutation[], { tombstones, forgottenCreatedEntities }: EntityOverlayStateRefs): Mutation[] {
  return recordsInEffect(rows).filter(row => row.type !== 'DELETE_ENTITY'
    || (tombstones.has(row.entityId) && !forgottenCreatedEntities.has(row.entityId)));
}
