/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Slot and state projections used by `settled-journal.ts` to compare recorded
 * mutations against the live overlay (#14640).
 */

import type { QuantitySet } from '@ifc-lite/data';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { readPropertyMutation, readPropertyValue, type PropertyOverlayContext } from './property-overlay-ops.js';
import { statesUnit } from './quantity-explicit-unit.js';
import { readQuantity, type QuantityOverlayContext } from './quantity-overlay-ops.js';
import { overlayRowKey } from './overlay-row-key.js';
import { ownRows } from './stored-set-rows.js';
import { attributeKey } from './types.js';
import type { Mutation, PropertyMutation, QuantityMutation, SetOverlaySnapshot } from './types.js';

type Kind = SetOverlaySnapshot['kind'];

/** `none`: the overlay has no row, so the file's own value shows. */
export type State = { row: 'none' | 'absent' } | { row: 'set'; value: unknown; detail?: unknown[] };
/** What a slot holds now; `shown` is the effective value behind a missing row. */
export interface Slot { key: string; row(): State; shown?(): State }
/** `file`: before it the file's own member showed, without a row. `rows`: the exact rows, where the record has them. */
export interface Write { slot: Slot; before: State | undefined; after: State; file?: true; rows?: Record<'before' | 'after', State> }

/** `shown` and `quantities`: what was read before or after one write, since many edits ask for the same. `quantities`
 * gives all of the element, for the edits of a whole set; without them a single one is read. */
export type Overlay = PropertyOverlayContext & QuantityOverlayContext & EntityOverlayStateRefs & {
  /** Attribute names of the class now, or of `type`. `null` names the class without a class change. */
  attributeLayout(entityId: number, type?: string | null): readonly string[] | undefined;
  shown?: Map<string, State>;
  quantities?: () => QuantitySet[] | undefined;
};

const NONE: State = { row: 'none' };
const ABSENT: State = { row: 'absent' };
const set = (value: unknown, ...detail: unknown[]): State => ({ row: 'set', value, detail });

export function sameState(a: State, b: State, detail: boolean): boolean {
  if (a.row !== 'set' || b.row !== 'set') return a.row === b.row;
  return sameOverlayValue(a.value, b.value) && (!detail || sameOverlayValue(a.detail, b.detail));
}

/** Whether a state says more than the value: its type and unit. */
export function knowsDetail(state: State): boolean { return state.row === 'set' && Boolean(state.detail?.length); }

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
    row: () => propertyState(readPropertyMutation(overlay.propertyMutations, entityId, setName, name)),
    shown: once(() => {
      const value = readPropertyValue(overlay, entityId, setName, name);
      return value === undefined ? ABSENT : set(value);
    }),
  };
  return {
    key: name,
    row: () => quantityState(overlay, entityId, setName, name, overlay.quantityMutations.get(overlayRowKey(entityId, setName, name))),
    shown: once(() => {
      const all = overlay.quantities?.();
      const quantity = all ? findQuantityInBaseSets(all, setName, name) : readQuantity(overlay, entityId, setName, name);
      return quantity ? set(quantity.value) : ABSENT;
    }),
  };
}

/** Whether the set is masked, and which members the created set of its name has. */
function setState(
  masked: boolean,
  created: { properties: { name: string }[] } | { quantities: { name: string }[] } | null | undefined,
  deletedRecordIds?: Iterable<number>,
): State {
  const members = !created ? null : 'properties' in created ? created.properties : created.quantities;
  const ids = deletedRecordIds ? [...deletedRecordIds].sort((a, b) => a - b) : [];
  return set([masked, members && members.map(member => member.name), ids.length ? ids : null]);
}

/** A whole-set edit writes every row of its set, also those it leaves as they are. */
function setWrites(overlay: Overlay, { before, after }: NonNullable<Mutation['setOverlay']>): Write[] {
  const { kind, entityId, setName } = after;
  const maskKey = `${entityId}:${setName}`;
  const own = { before: setState(before.masked, before.created, before.deletedRecordIds), after: setState(after.masked, after.created, after.deletedRecordIds) };
  const writes: Write[] = [{
    slot: {
      key: '\0set', // no member has this name
      row: () => kind === 'property'
        ? setState(overlay.deletedPsets.has(maskKey), overlay.newPsets.get(entityId)?.get(setName), overlay.deletedPsetRecords?.get(entityId)?.get(setName))
        : setState(overlay.deletedQsets.has(maskKey), overlay.newQsets.get(entityId)?.get(setName), overlay.deletedQsetRecords?.get(entityId)?.get(setName)),
    },
    ...own,
  }];
  const rows = (side: SetOverlaySnapshot): Map<string, State> => new Map(ownRows(side)
    .map(([member, row]) => [member, kind === 'property'
      ? propertyState(row as PropertyMutation)
      : quantityState(overlay, entityId, setName, member, row as QuantityMutation)]));
  const old = rows(before), next = rows(after);
  for (const member of new Set([...old.keys(), ...next.keys()])) {
    writes.push({ slot: memberSlot(overlay, kind, entityId, setName, member), before: old.get(member) ?? NONE, after: next.get(member) ?? NONE });
  }
  return writes;
}

export function writesOf(overlay: Overlay, record: Mutation): Write[] {
  const { type, entityId, psetName, propName, attributeName, oldValue, newValue } = record;
  if (record.setOverlay) return setWrites(overlay, record.setOverlay);
  // An override's record names no earlier value when the file's own one showed.
  const earlier = oldValue === null || oldValue === undefined ? undefined : set(oldValue);
  if (type === 'UPDATE_ENTITY_TYPE') {
    const row = () => {
      const retype = overlay.typeMutations.get(entityId);
      return retype ? set(retype.newType, retype.predefinedType ?? null) : NONE;
    };
    // Undo of the first retype restores an empty class slot even when the
    // host supplied the original class in oldValue. Redo can start there.
    return [{ slot: { key: '', row }, before: earlier, after: set(newValue, record.predefinedType ?? null),
      file: record.predefinedBefore?.type === null ? true : undefined }];
  }
  if (attributeName !== undefined && (type === 'UPDATE_ATTRIBUTE' || type === 'UPDATE_POSITIONAL_ATTRIBUTE')) {
    const layout = overlay.attributeLayout(entityId);
    const positional = type === 'UPDATE_POSITIONAL_ATTRIBUTE';
    const index = positional ? Number(attributeName.slice(1)) : layout?.indexOf(attributeName) ?? -1;
    const name = positional ? layout?.[index] : attributeName;
    const row = () => {
      const slots = overlay.positionalAttrMutations.get(entityId);
      if (slots?.has(index)) return set(slots.get(index), 'positional');
      const override = name === undefined ? undefined : overlay.attributeMutations.get(attributeKey(entityId, name));
      return override ? set(override.value, 'named') : NONE;
    };
    const spelling = positional ? 'positional' : 'named';
    const displaced = record.displacedAttribute;
    const before = displaced ? set(displaced.value, 'index' in displaced ? 'positional' : 'named')
      : record.oldValueCleared ? set(null, 'positional')
      : earlier ? set(oldValue, spelling) : undefined;
    return [{ slot: { key: '', row }, before, after: set(newValue, spelling), file: record.oldFromFile }];
  }
  if (psetName === undefined || propName === undefined) return [];
  const kind = type.endsWith('_QUANTITY') ? 'quantity' : 'property';
  // A quantity that keeps the unit of the file has no unit in its row, though the record names it (#14755).
  // A deletion names the type and unit of what it deleted as its own.
  const deleted = type === 'DELETE_PROPERTY' && record.valueType !== undefined;
  const rows = record.rows, taken = (removed: boolean | undefined) => unitTaken(overlay, entityId, psetName, propName, removed);
  return [{
    slot: memberSlot(overlay, kind, entityId, psetName, propName),
    before: type.startsWith('CREATE') || (kind === 'quantity' && oldValue === null && !record.oldFromFile) ? ABSENT // only a deleted quantity has no old value
      : kind === 'quantity' && oldValue === null && record.oldFromFile ? NONE
      : deleted ? set(oldValue ?? null, record.valueType, record.oldUnit === null ? undefined : record.unit, record.dataType)
      : record.oldValueType !== undefined ? set(oldValue ?? null, record.oldValueType, record.oldUnit ?? undefined, record.oldDataType)
        : record.oldQuantityType === undefined ? set(oldValue ?? null) : set(oldValue, record.oldQuantityType, record.oldUnitFromFile ? undefined : record.oldUnit ?? undefined, taken(record.oldUnitRemoved)),
    after: type.startsWith('DELETE') ? ABSENT
      : kind === 'quantity' ? set(newValue, record.quantityType, record.unitFromFile ? undefined : record.unit, taken(record.unitRemoved))
        : set(newValue ?? null, record.valueType, record.unitFromFile ? undefined : record.unit, record.dataType),
    file: record.oldFromFile,
    ...(rows && { rows: { before: propertyState(rows.before ?? undefined), after: propertyState(rows.after ?? undefined) } }),
  }];
}

export function holds({ row, shown }: Slot, state: State, detail: boolean): boolean {
  const now = row();
  // Only a set row says everything; behind any other one the file may show.
  return sameState(state, now, detail)
    || (now.row !== 'set' && state.row !== 'none' && !detail && shown !== undefined && sameState(state, shown(), false));
}

/** Whether an edit that left `after` can have been in effect when `next` was recorded, as far as that record knows. */
export function precedes(after: State, { before, rows, file }: Write): boolean {
  if (rows) return sameState(after, rows.before, true);
  if (!before || after.row === 'none') return !before || file === true || before.row !== 'set';
  return !file && sameState(after, before, false);
}
