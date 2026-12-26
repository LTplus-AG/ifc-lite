/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Where undo puts back the journal rows that a compound edit removed, once rows of another view stand between (#14779). */
import type { CompoundInverse } from './compound-inverse.js';
import type { CompoundRecord } from './compound-recording.js';
import { journalBlocks } from './merge-compound-records.js';
import type { Mutation } from './types.js';

interface Side { rows: readonly Mutation[]; records: readonly CompoundRecord[] }

/** Give the removed rows their successor in the merged journal: the next row of their own view, or a newer row of the
 * other one before it. Goes back through the undo steps, because each one leaves the journal that the next one finds. */
export function anchorRemovedRows(journal: readonly Mutation[], preferred: Side, other: Side): CompoundRecord[] {
  const owners = new Map([preferred, other].flatMap(({ records }) => records.flatMap(record => record.written.map(id => [id, record] as const))));
  const second = new Set(other.records), anchored = new Map<CompoundRecord, CompoundRecord>();
  const idsOf = ({ rows, records }: Side) => new Set([...rows, ...records.flatMap(({ inverse }) => inverse.history.map(row => row.mutation))].map(row => row.id));
  const ids = [idsOf(preferred), idsOf(other)] as const, rows = [...journal];
  while (rows.length) {
    const record = owners.get(rows.pop()!.id);
    if (!record || anchored.has(record) || owners.get(rows[rows.length - 1]?.id) === record || !record.inverse.history.length) continue;
    const late = second.has(record), own = ids[late ? 1 : 0];
    const blocks = new Map(journalBlocks(rows.filter(row => !own.has(row.id)), (late ? preferred : other).records)
      .map(block => [block.rows[0].id, block.timestamp]));
    anchored.set(record, { ...record, inverse: { ...record.inverse, history: putBack(rows, record.inverse.history, own, owners, blocks, late) } });
  }
  return [...preferred.records, ...other.records].map(record => anchored.get(record) ?? record);
}

/** Do what undo does with `rows`, from the last removed row to the first, and return where each one went. */
function putBack(rows: Mutation[], history: CompoundInverse['history'], own: ReadonlySet<string>,
  owners: ReadonlyMap<string, CompoundRecord>, blocks: ReadonlyMap<string, number>, second: boolean): CompoundInverse['history'] {
  const result = [...history], present = new Set(rows.map(row => row.id));
  // At exactly the same time, the rows of the second view come first, as in the merged journal.
  const newer = (id: string, timestamp: number) => {
    const time = blocks.get(id);
    return time !== undefined && (time > timestamp || (second && time === timestamp));
  };
  let last = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const { mutation, beforeId, update } = history[i], { id, timestamp } = mutation;
    if (update || beforeId === undefined) continue;
    if (present.has(id)) rows.splice(rows.findIndex(row => row.id === id), 1);
    const limit = beforeId === null ? rows.length : rows[last]?.id === beforeId ? last : rows.findIndex(row => row.id === beforeId);
    if (limit < 0) continue; // A deleted element took its successor along; undo of that deletion returns it first.
    let from = limit;
    while (from > 0 && !own.has(rows[from - 1].id)) from--;
    const owner = owners.get(id), sameEdit = (row: Mutation | undefined) => owner !== undefined && row !== undefined && owners.get(row.id) === owner;
    last = limit;
    // Undo needs the rows of a compound edit next to each other.
    if (!sameEdit(rows[limit])) {
      if (sameEdit(rows[from - 1])) last = from;
      else for (let at = from; at < limit; at++) if (newer(rows[at].id, timestamp)) { last = at; break; }
    }
    result[i] = { ...history[i], beforeId: rows[last]?.id ?? null };
    rows.splice(last, 0, mutation);
    present.add(id);
  }
  return result;
}
