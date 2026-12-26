/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compound edits stay one undo step when their view is merged into another (#14779).
 * Their inverses then restore into a state that also holds the other view's edits. */
import type { CompoundInverse } from './compound-inverse.js';
import type { CompoundRecord } from './compound-recording.js';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { assertUndoCompatible } from './merge-conflicts.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import type { Mutation } from './types.js';

type MapInverse = CompoundInverse['maps'][number];
type PositionField = 'newEntities' | 'overriddenEntities';

/** Rows that follow from the edits. Both views can have them for the same element. */
const DERIVED: ReadonlySet<keyof OverlaySnapshot> = new Set<keyof OverlaySnapshot>(['propertyTargets', 'quantityTargets', 'propertyKeysByEntity',
  'quantityKeysByEntity', 'attributeKeysByEntity', 'overriddenEntities', 'overriddenSourceIds', 'blindPropertyEntities']);

/** Every position that the records can put a record of `field` back to. */
export function recordedPositions(records: readonly CompoundRecord[], field: PositionField): number[] {
  return records.flatMap(({ inverse }) => [
    ...inverse.maps.flatMap(map => map.field === field ? map.entries.flatMap(entry => entry.position ?? [])
      : map.field === 'creationPositions' && field === 'newEntities'
        ? map.entries.map(entry => entry.present ? entry.value as number : entry.key as number) : []),
    ...(inverse.places ?? []).flatMap(places => places.field === field ? places.positions.map(([, position]) => position) : []),
  ]);
}

/** Refuse a record whose undo would overwrite an edit of the other view. */
function assertSeparate({ inverse }: CompoundRecord, other: OverlaySnapshot): void {
  const refuse = () => { throw new Error('Conflicting edits belong to a compound edit, which cannot be undone in one step after the merge.'); };
  for (const { field, entries } of inverse.maps) {
    if (DERIVED.has(field)) continue;
    const rows = other[field] as Map<unknown, unknown>;
    for (const entry of entries) {
      const row = rows.get(entry.key);
      // Both views may add their own sets to one element.
      if (row instanceof Map && entry.nested?.kind === 'map') { if (entry.nested.entries.some(({ key }) => row.has(key))) refuse(); }
      else if (rows.has(entry.key)) refuse();
    }
  }
  for (const { field, entries } of inverse.sets) {
    if (!DERIVED.has(field) && entries.some(({ key }) => (other[field] as Set<unknown>).has(key))) refuse();
  }
}

/** Refuse a record of the preferred view whose undo would overwrite or remove an edit of the other view that the
 * merged state shows. Where both have a value, the preferred one already took the place of the other. */
function assertUndoKeeps({ inverse }: CompoundRecord, own: OverlaySnapshot, other: OverlaySnapshot): void {
  const refuse = () => { throw new Error('Undoing a compound edit of the preferred view would overwrite an edit of the other view after the merge.'); };
  for (const { field, entries } of inverse.maps) {
    if (DERIVED.has(field)) continue;
    const mine = own[field] as Map<unknown, unknown>, theirs = other[field] as Map<unknown, unknown>;
    for (const { key, nested } of entries) {
      if (!theirs.has(key)) continue;
      const row = theirs.get(key), kept = mine.get(key);
      if (row instanceof Map && nested?.kind === 'map') {
        if (nested.entries.some(member => row.has(member.key) && !(kept instanceof Map && kept.has(member.key)))) refuse();
      } else if (!mine.has(key)) refuse();
    }
  }
  for (const { field, entries } of inverse.sets) {
    // Undo takes back a mark that the other view set as well.
    if (!DERIVED.has(field) && entries.some(({ key, present }) => !present && (other[field] as Set<unknown>).has(key))) refuse();
  }
}

/** The record for the merged state: `other` is the state of the view that it is merged with. */
function rebased(record: CompoundRecord, other: OverlaySnapshot, scales?: Readonly<Record<PositionField, ReadonlyMap<number, number>>>): CompoundRecord {
  const { inverse } = record;
  // An element that both views edited keeps its candidate row; undo derives it anew from the edits that are left.
  const reindex = new Set(record.reindex);
  const shared = (id: unknown) => other.overriddenEntities.has(id as number);
  const at = (field: PositionField, position: number) => scales?.[field].get(position) ?? position;
  const maps = inverse.maps.map((map): MapInverse => {
    const { field } = map;
    if (field === 'propertyTargets' || field === 'quantityTargets') {
      return { ...map, entries: map.entries.filter(({ key }) => !other[field].has(key as string)) };
    }
    if (field === 'overriddenEntities') {
      for (const { key } of map.entries) if (shared(key)) reindex.add(key as number);
      return { ...map, entries: map.entries.filter(({ key }) => !shared(key))
        .map(entry => entry.position === undefined ? entry : { ...entry, position: at(field, entry.position) }) };
    }
    if (field === 'newEntities') {
      return { ...map, entries: map.entries.map(entry => entry.position === undefined ? entry : { ...entry, position: at(field, entry.position) }) };
    }
    if (field === 'creationPositions' && scales) {
      // In its own view a record without a row stood at its express id. Merged ones always need the row.
      return { ...map, entries: map.entries.map(entry => (
        { key: entry.key, present: true, value: at('newEntities', (entry.present ? entry.value : entry.key) as number) })) };
    }
    return map;
  });
  const sets = inverse.sets.map(set => set.field === 'overriddenSourceIds'
    ? { ...set, entries: set.entries.filter(({ key }) => { if (shared(key)) reindex.add(key as number); return !shared(key); }) }
    : set.field === 'blindPropertyEntities'
      ? { ...set, entries: set.entries.filter(({ key }) => !other.blindPropertyEntities.has(key as number)) }
      : set);
  const places = inverse.places?.map(({ field, positions }) => ({ field, positions: positions
    .filter(([id]) => !scales || field !== 'overriddenEntities' || !shared(id))
    .map(([id, position]): [number, number] => [id, at(field as PositionField, position)]) }));
  // Rows of the other view stand between, so only neighbours still tell where a row was.
  const history = inverse.history.map(({ nextId, ...row }) => nextId === undefined ? row : { ...row, beforeId: nextId });
  return { ...record, reindex: [...reindex], inverse: { maps, sets, ...(places && { places }), history, historyLength: null } };
}

/** The records of both views for the merged one. `scales` moves the positions of the other view's records.
 * Records that an earlier merge brought are in both views: they are the same edits, not overlapping ones. */
export function mergeCompoundRecords(
  preferred: { state: OverlaySnapshot; records: readonly CompoundRecord[] },
  other: { state: OverlaySnapshot; records: readonly CompoundRecord[] },
  scales: Readonly<Record<PositionField, ReadonlyMap<number, number>>>,
): { own: CompoundRecord[]; added: CompoundRecord[] } {
  const without = (records: readonly CompoundRecord[], known: ReadonlySet<string>) => records.filter(record => !record.written.some(id => known.has(id)));
  const written = (records: readonly CompoundRecord[]) => new Set(records.flatMap(record => record.written));
  const added = without(other.records, written(preferred.records)), distinct = without(preferred.records, written(other.records));
  for (const record of added) assertSeparate(record, preferred.state);
  for (const record of distinct) assertUndoKeeps(record, preferred.state, other.state);
  assertUndoCompatible({ state: preferred.state, records: distinct }, { state: other.state, records: added });
  return { own: preferred.records.map(record => rebased(record, other.state)), added: added.map(record => rebased(record, preferred.state, scales)) };
}

interface Block { rows: Mutation[]; timestamp: number }

/** The journal in runs that nothing may come between: undo needs the rows of a compound edit next to each other. */
export function journalBlocks(rows: readonly Mutation[], records: readonly CompoundRecord[]): Block[] {
  const present = new Set(rows.map(row => row.id)), owners = new Map<string, CompoundRecord>();
  // A later edit removed some rows of this one, and its undo puts them back beside a neighbour.
  const incomplete = new Set<CompoundRecord>();
  for (const record of records) {
    for (const id of record.written) owners.set(id, record);
    if (record.written.some(id => present.has(id)) && !record.written.every(id => present.has(id))) incomplete.add(record);
  }
  const blocks: Block[] = [];
  let open = false, last: CompoundRecord | undefined;
  for (const row of rows) {
    const owner = owners.get(row.id);
    if (open || (owner && owner === last)) {
      const block = blocks[blocks.length - 1];
      block.rows.push(row);
      block.timestamp = Math.max(block.timestamp, row.timestamp);
    } else blocks.push({ rows: [row], timestamp: row.timestamp });
    if (owner && incomplete.has(owner)) open = true;
    last = owner;
  }
  return blocks;
}

/** Both journals by time. Each keeps its own order, and a compound edit stays in one piece. */
export function mergeJournals(
  other: readonly Mutation[], otherRecords: readonly CompoundRecord[],
  preferred: readonly Mutation[], preferredRecords: readonly CompoundRecord[],
): Mutation[] {
  const own = new Map(preferred.map(row => [row.id, row])), follows = new Map<string, string>();
  let shared: string | undefined;
  const added = other.filter(row => {
    const known = own.get(row.id);
    if (known && !sameOverlayValue(row, known)) throw new Error('Conflicting overlay history entries.');
    if (known) shared = row.id;
    else if (shared !== undefined) follows.set(row.id, shared);
    return !known;
  });
  const left = journalBlocks(added, otherRecords), right = journalBlocks(preferred, preferredRecords), rows: Mutation[] = [];
  // A row that the other view wrote after a shared one stays behind it, also with the same time.
  const placed = new Set<string>(), ready = (block: Block) => {
    const after = follows.get(block.rows[block.rows.length - 1].id);
    return after === undefined || placed.has(after);
  };
  for (let i = 0, j = 0; i < left.length || j < right.length;) {
    const next = j >= right.length || (i < left.length && left[i].timestamp <= right[j].timestamp && ready(left[i])) ? left[i++] : right[j++];
    for (const row of next.rows) { rows.push(row); placed.add(row.id); }
  }
  return rows;
}
