// SPDX-License-Identifier: MPL-2.0
import { inspectRecords } from './indexed-mutation-history.js';
import type { Mutation } from './types.js';

/** Slot 5 on a product is ObjectPlacement. Only an IfcTypeObject layout
 * declares HasPropertySets there. Resolve the effective layout once per read. */
export function hasTypeSetSlot(layout: readonly string[] | undefined, rows: readonly Mutation[]): boolean {
  // A standalone view can lack a bound file. An explicit list still
  // distinguishes a type from a product's single ObjectPlacement reference.
  if (!layout) return rows.some(row => !row.undone && typeSetList(row) &&
    (row.attributeName === 'HasPropertySets' || Array.isArray(row.newValue)));
  return layout[5] === 'HasPropertySets';
}

export function typeSetList(row: Mutation): boolean {
  return (row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'HasPropertySets') ||
    (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === '@5');
}

// A STEP pass gives us one frozen journal snapshot. Live and draft journals
// already have a per-record index, and mutable caller arrays must never be cached.
const snapshots = new WeakMap<readonly Mutation[], Map<number, number[]>>();

export function ownershipRows(rows: readonly Mutation[], ...ids: number[]): Mutation[] {
  const records = new Set(ids);
  if (!Object.isFrozen(rows)) return inspectRecords(rows, records);
  let index = snapshots.get(rows);
  if (!index) {
    index = new Map();
    for (const [position, row] of rows.entries()) {
      const list = index.get(row.entityId);
      if (list) list.push(position);
      else index.set(row.entityId, [position]);
    }
    snapshots.set(rows, index);
  }
  const positions = [...records].flatMap(id => index.get(id) ?? []);
  return positions.sort((a, b) => a - b).map(position => rows[position]);
}
