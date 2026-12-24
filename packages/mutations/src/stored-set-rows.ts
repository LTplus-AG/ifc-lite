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

/** The sets that wrote one joined text, as far as the journal has been read. */
interface Writers {
  last: string;
  /** By value: the sets that wrote it, the latest last. */
  wrote: Map<string, Set<string>>;
  /** By value: the first set that had it before an edit, so that undoing this edit writes it. A set that names
   * it later as its old value only read the shared row. */
  replaced: Map<string, Set<string>>;
}

function contentOf({ operation, value = null }: Partial<Row>): string {
  if (operation === 'DELETE') return '';
  return typeof value === 'object' ? JSON.stringify(value, encodeNonFiniteNumbers) : `${typeof value} ${value}`;
}

/** Reads a journal in its order and tells whose a row was at each edit. Earlier versions did not mark an
 * undone edit in it, so the value of a row counts too: it is the row of the set that last wrote this value. */
class RowOwners {
  private readonly texts = new Map<string, Writers>();

  /** The sets that `row` can be of, the most likely last, or undefined where the journal does not know its text or value. */
  private setsWith(text: string, row: Row): Set<string> | undefined {
    const known = this.texts.get(text), content = contentOf(row);
    return known?.wrote.get(content) ?? known?.replaced.get(content);
  }

  private write(entityId: number, set: string, member: string, row: Partial<Row>, old?: unknown): void {
    const text = propertyKey(entityId, set, member), content = contentOf(row);
    let known = this.texts.get(text);
    if (!known) this.texts.set(text, known = { last: set, wrote: new Map(), replaced: new Map() });
    if (old !== undefined && old !== null) {
      const before = contentOf({ value: old as Row['value'] } as Partial<Row>);
      if (!known.wrote.has(before) && !known.replaced.has(before)) known.replaced.set(before, new Set([set]));
    }
    const sets = known.wrote.get(content) ?? new Set();
    sets.delete(set);
    known.wrote.set(content, sets.add(set));
    known.last = set;
  }

  /** Settle the sides of the next record, then note what it wrote. */
  read(record: Mutation): void {
    const { entityId, psetName: set, propName: member, setOverlay: sides, newValue, oldValue } = record;
    if (set === undefined) return;
    if (!sides?.before || !sides.after) {
      const operation = record.type.startsWith('DELETE') ? 'DELETE' : 'SET';
      if (member !== undefined) this.write(entityId, set, member, { operation, value: newValue } as Partial<Row>, oldValue);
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
      return sets ? [...sets].at(-1) !== set : listed || (this.texts.get(text)?.last ?? set) !== set;
    });
    sides.before = settled(sides.before);
    sides.after = settled(sides.after, wrote);
    for (const [name, row] of ownRows(sides.after)) if (wrote(prefix + name, row)) this.write(entityId, set, name, row);
  }

  /** Undoing an edit of `Q` in 4.2.3 also gave `Q` the live row of `Q:X`. Give it back to the set that wrote its value. */
  settleLive(rows: Array<PropertySnapshotRow | QuantitySnapshotRow>, created: Iterable<readonly [entityId: number, set: PropertySet | QuantitySet]>): void {
    const members = new Set(Array.from(created, ([id, set]) => ('properties' in set ? set.properties : set.quantities).map(({ name }) => overlayRowKey(id, set.name, name))).flat());
    for (const row of rows) {
      const [entityId, set, member, value] = row, text = propertyKey(entityId, set, member);
      const sets = this.setsWith(text, value);
      // One that an added set lists stays there: undoing an edit of `Q:X.A` wrote the value of `Q.X:A` in both.
      if (!sets || sets.has(set) || (value.operation === 'SET' && members.has(overlayRowKey(entityId, set, member)))) continue;
      const owner = [...sets].at(-1)!;
      row[1] = owner;
      row[2] = text.slice(propertyKey(entityId, owner, '').length);
    }
  }
}

/** Decides once, while a saved session is opened, whose rows its earlier records hold: at each edit the
 * journal tells which set wrote them. Where it tells nothing, they stay with the set of the record. */
export function settleStoredRows({ state, journal }: OverlaySnapshotV1): void {
  const forgotten = state.forgotten.flatMap(({ expressId, rows }) => rows ? [{ expressId, rows }] : []);
  const records = [...forgotten.map(({ rows }) => rows.journal), journal].flat();
  if (!records.some(({ setOverlay }) => setOverlay?.before && setOverlay.after && !(setOverlay.before.ownRows && setOverlay.after.ownRows))) return;
  const property = new RowOwners(), quantity = new RowOwners();
  for (const record of records) (record.type.includes('QUANTITY') ? quantity : property).read(record);
  property.settleLive(state.properties, state.createdSets.property);
  quantity.settleLive(state.quantities, state.createdSets.quantity);
  for (const { expressId, rows } of forgotten) {
    property.settleLive(rows.properties, rows.createdSets.property.map(set => [expressId, set]));
    quantity.settleLive(rows.quantities, rows.createdSets.quantity.map(set => [expressId, set]));
  }
}
