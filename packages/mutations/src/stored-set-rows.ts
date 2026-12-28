/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rows that a whole-set record stores. Their text joins set and member with ':', so that of `Q:X`
 * with `A` is that of `Q` with `X:A`. A record marked `ownRows` holds only rows of its own set.
 * Earlier versions wrote records without the mark, which can also hold rows of another set (#14841).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { encodeNonFiniteNumbers } from './nonfinite-json.js';
import { overlayRowKey } from './overlay-row-key.js';
import type { OverlaySnapshotV1, PropertySnapshotRow, QuantitySnapshotRow } from './overlay-snapshot-types.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { propertyKey, type Mutation, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot } from './types.js';

type Row = PropertyMutation | QuantityMutation;

/** Whether `row` is one of another set. `listed`: the record names it in `otherSets`. */
type OfOther = (text: string, row: Row, listed: boolean) => boolean;

/** The member and row of each entry that belongs to the set of `side`. The one place that reads a side without
 * the mark: there, a row that it names in `otherSets` is one of another set, unless `ofOther` knows better. */
export function ownRows(side: SetOverlaySnapshot, ofOther: OfOther = (_text, _row, listed) => listed): Array<[member: string, row: Row]> {
  const prefix = propertyKey(side.entityId, side.setName, ''); // `quantityKey` gives the same text
  const named = side.ownRows ? undefined : new Map<string, Row>(side.otherSets);
  const rows: Array<[string, Row]> = [];
  for (const [text, row] of side.entries as Array<[string, Row]>) {
    // One that a host has changed since is a row of its own.
    if (named && ofOther(text, row, named.has(text) && sameOverlayValue(named.get(text), row))) continue;
    if (text.startsWith(prefix)) rows.push([text.slice(prefix.length), row]);
  }
  return rows;
}

/** `side` with only the rows of its own set, and the mark that says so. */
export function withOwnRows(side: SetOverlaySnapshot, ofOther?: OfOther): SetOverlaySnapshot {
  if (side.ownRows) return side;
  const { otherSets: _, ...rest } = side;
  const entries = ownRows(side, ofOther).map(([member, row]) => [propertyKey(side.entityId, side.setName, member), row]);
  return { ...rest, entries, ownRows: true } as SetOverlaySnapshot;
}

/** What a row says beside its value: type, unit, data type, and whether a unit was removed. Undefined where a record does not tell. */
type Details = readonly [type?: number, unit?: string | null, dataType?: string | null, unitRemoved?: boolean];
/** A set that wrote a value, or that had it before an edit (`old`), so that undoing this edit writes it. */
interface Writer { set: string; details: Details; old: boolean; undone?: boolean }
/** The sets that wrote one joined text, as far as the journal has been read; by value, the latest last. */
interface Writers { last: string; byValue: Map<string, Writer[]> }

function valueKey(operation: Row['operation'], value: unknown): string {
  if (operation === 'DELETE') return '';
  return typeof value === 'object' || value === undefined ? JSON.stringify(value ?? null, encodeNonFiniteNumbers) : `${typeof value} ${String(value)}`;
}

/** A stored row is complete: what it does not name, it does not have. */
function rowDetails(row: { operation: string; valueType?: number; quantityType?: number; unit?: string; dataType?: string; unitRemoved?: boolean }): Details {
  return row.operation === 'DELETE' ? [] : [row.valueType ?? row.quantityType, row.unit ?? null, row.dataType ?? null, row.unitRemoved ?? false];
}

/** Whether no detail that both know differs. An undo that leaves no unit marks it as removed, so this mark can be left out. */
function alike(a: Details, b: Details, marks = false): boolean {
  return a.every((detail, i) => detail === undefined || b[i] === undefined || detail === b[i] || (i === 3 && !marks));
}

/** Reads a journal in its order and tells whose a row was at each edit. Earlier versions did not mark an undone
 * edit in it, so the content of a row counts too: it is the row of the set that last wrote this content. */
class RowOwners {
  private readonly texts = new Map<string, Writers>();
  /** Foreign entries dropped from unmarked legacy `setOverlay` snapshots, keyed by the claiming `(entityId, set, member)`. */
  private readonly misattributed = new Map<string, Row[]>();

  /** The sets that `row` can be of, the most likely last, or undefined where the journal does not know its text or
   * value. Where no set wrote all that the row says, its value alone counts. When `liveOnly` is set, undone writes
   * are ignored so an undone edit never steals a live row. */
  private setsWith(text: string, row: Row, liveOnly = false): Set<string> | undefined {
    const all = this.texts.get(text)?.byValue.get(valueKey(row.operation, row.value));
    const writers = liveOnly ? all?.filter(writer => !writer.undone) : all;
    if (!writers?.length) return undefined;
    const details = rowDetails(row), same = writers.filter(writer => alike(details, writer.details));
    const exact = same.filter(writer => alike(details, writer.details, true));
    // Live reassignment requires compatible unit/type details; historical setOverlay resolution keeps the value-only fallback.
    const found = (liveOnly ? [exact, same] : [exact, same, writers]).find(({ length }) => length > 0);
    if (!found) return undefined;
    const wrote = found.filter(({ old }) => !old);
    const sets = new Set<string>();
    for (const { set } of wrote.length ? wrote : found) { sets.delete(set); sets.add(set); }
    return sets;
  }

  private write(text: string, set: string, value: string, details: Details, undone = false): Map<string, Writer[]> {
    const known = this.texts.get(text) ?? { last: set, byValue: new Map<string, Writer[]>() };
    this.texts.set(text, known);
    known.last = set;
    const others = (known.byValue.get(value) ?? []).filter(
      writer => writer.old || Boolean(writer.undone) !== undone || writer.set !== set || !sameOverlayValue(writer.details, details),
    );
    known.byValue.set(value, [...others, { set, details, old: false, ...(undone && { undone }) }]);
    return known.byValue;
  }

  /** Note the edit of one member. */
  private readSingle(record: Mutation, set: string, member: string): void {
    const { entityId, type, newValue, oldValue, unit, unitRemoved } = record, text = propertyKey(entityId, set, member);
    const deletes = type.startsWith('DELETE');
    // A record with a unit mark says so when there is no unit.
    const byValue = this.write(text, set, valueKey(deletes ? 'DELETE' : 'SET', newValue), deletes ? []
      : [record.valueType ?? record.quantityType, unit ?? (unitRemoved === undefined ? undefined : null), record.dataType, unitRemoved], Boolean(record.undone));
    if (oldValue === undefined || oldValue === null) return;
    const value = valueKey('SET', oldValue), details: Details = [record.oldValueType ?? record.oldQuantityType, record.oldUnit, record.oldDataType];
    const writers = byValue.get(value) ?? [];
    // A set that names what is known as its old value only read the shared row.
    if (!writers.some(writer => alike(details, writer.details))) byValue.set(value, [{ set, details, old: true }, ...writers]);
  }

  /** Settle the sides of the next record, then note what it wrote. */
  read(record: Mutation): void {
    const { entityId, psetName: set, propName: member, setOverlay: sides, newValue } = record;
    if (set === undefined) return;
    if (!sides?.before || !sides.after) {
      if (member !== undefined) this.readSingle(record, set, member);
      return;
    }
    const given = new Set(member !== undefined ? [member] : Array.isArray(newValue) ? newValue.map((row: unknown) => (row as { name?: unknown } | null)?.name) : []);
    const before = new Map<string, Row>(sides.before.entries), prefix = propertyKey(entityId, set, '');
    const wrote = (text: string, row: Row) => !before.has(text) || !sameOverlayValue(before.get(text), row) || given.has(text.slice(prefix.length));
    const settled = (side: SetOverlaySnapshot, own: typeof wrote = () => false) => withOwnRows(side, (text, row, listed) => {
      // Since 5.3 a record names the detached sets, and one of properties has only rows of its own.
      if (side.kind === 'property' && side.detachedGlobalIds) return false;
      if (own(text, row)) return false;
      const sets = this.setsWith(text, row);
      const other = sets ? [...sets].at(-1) !== set : listed || (this.texts.get(text)?.last ?? set) !== set;
      if (other && text.startsWith(prefix)) {
        const key = overlayRowKey(entityId, set, text.slice(prefix.length));
        const dropped = this.misattributed.get(key) ?? [];
        dropped.push(row);
        this.misattributed.set(key, dropped);
      }
      return other;
    });
    sides.before = settled(sides.before);
    sides.after = settled(sides.after, wrote);
    for (const [name, row] of ownRows(sides.after)) if (wrote(prefix + name, row)) this.write(prefix + name, set, valueKey(row.operation, row.value), rowDetails(row), Boolean(record.undone));
  }

  /** Undoing an edit of `Q` in 4.2.3/5.4.0 also gave `Q` the live row of `Q:X`. Give it back only when an unmarked
   * legacy `setOverlay` of `(entityId, set)` actually dropped that exact row as foreign and a non-undone writer owns it. */
  settleLive(rows: Array<PropertySnapshotRow | QuantitySnapshotRow>, created: Iterable<readonly [entityId: number, set: PropertySet | QuantitySet]>): void {
    const members = new Set(Array.from(created, ([id, set]) => ('properties' in set ? set.properties : set.quantities).map(({ name }) => overlayRowKey(id, set.name, name))).flat());
    for (const row of rows) {
      const [entityId, set, member, value] = row, key = overlayRowKey(entityId, set, member);
      if (!this.misattributed.get(key)?.some(entry => sameOverlayValue(entry, value))) continue;
      const text = propertyKey(entityId, set, member);
      const sets = this.setsWith(text, value, true);
      // One that an added set lists stays there: undoing an edit of `Q:X.A` wrote the value of `Q.X:A` in both.
      if (!sets || sets.has(set) || (value.operation === 'SET' && members.has(key))) continue;
      const owner = [...sets].at(-1)!;
      row[1] = owner;
      row[2] = text.slice(propertyKey(entityId, owner, '').length);
    }
  }
}

function settleScope(
  records: Mutation[],
  properties: PropertySnapshotRow[],
  quantities: QuantitySnapshotRow[],
  createdProperties: Iterable<readonly [entityId: number, set: PropertySet]>,
  createdQuantities: Iterable<readonly [entityId: number, set: QuantitySet]>,
): void {
  if (!records.some(({ setOverlay }) => setOverlay?.before && setOverlay.after && !(setOverlay.before.ownRows && setOverlay.after.ownRows))) return;
  const property = new RowOwners(), quantity = new RowOwners();
  for (const record of records) (record.type.includes('QUANTITY') ? quantity : property).read(record);
  property.settleLive(properties, createdProperties);
  quantity.settleLive(quantities, createdQuantities);
}

/** Decides once, while a saved session is opened, whose rows its earlier records hold: at each edit the
 * journal tells which set wrote them. Where it tells nothing, they stay with the set of the record. */
export function settleStoredRows({ state, journal }: OverlaySnapshotV1): void {
  settleScope(journal, state.properties, state.quantities, state.createdSets.property, state.createdSets.quantity);
  for (const { expressId, rows } of state.forgotten) {
    if (!rows) continue;
    settleScope(
      rows.journal, rows.properties, rows.quantities,
      rows.createdSets.property.map(set => [expressId, set]),
      rows.createdSets.quantity.map(set => [expressId, set]),
    );
  }
}
