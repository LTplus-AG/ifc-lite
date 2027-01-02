/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rows of a whole created set, as one history record keeps them.
 *
 * `createPropertySet()` and `createQuantitySet()` record one mutation per set, with
 * all rows in `newValue`. Rows come back from a change file, so they are read
 * field by field.
 */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { PropertyValue } from './types.js';

export type PropertyRow = { name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string };
export type QuantityRow = { name: string; value: number; quantityType: QuantityType; unit?: string };

/** Store the rows of a created set in `Mutation.newValue`; `propertyRows` and `quantityRows` read them back. */
export function historyRows(rows: PropertyRow[] | QuantityRow[]): PropertyValue {
  // The public type of `newValue` names single values only. Widening it would break every reader of the history.
  return rows as unknown as PropertyValue;
}

/** The property rows of a recorded set. A malformed row is left out with a warning. */
export function propertyRows(value: readonly unknown[], setName: string): PropertyRow[] {
  return readRows(value, setName, (row, name) => {
    // JSON drops an undefined value; the row still names a property.
    const content = row.value ?? null;
    const type = row.type ?? undefined;
    if (!isPropertyValue(content) || !(type === undefined || isMember(PropertyValueType, type))) return undefined;
    return {
      name,
      value: content,
      ...(type !== undefined && { type }),
      ...(typeof row.unit === 'string' && { unit: row.unit }),
      ...(typeof row.dataType === 'string' && { dataType: row.dataType }),
    };
  });
}

/** Keep the last row of each name, matching how earlier created-set writes settled overlay rows. */
export function lastPropertyRows(value: readonly unknown[], setName: string): PropertyRow[] {
  const byName = new Map<string, PropertyRow>();
  for (const row of propertyRows(value, setName)) {
    byName.delete(row.name);
    byName.set(row.name, row);
  }
  return [...byName.values()];
}

/** The quantity rows of a recorded set. A malformed row is left out with a warning. */
export function quantityRows(value: readonly unknown[], setName: string): QuantityRow[] {
  return readRows(value, setName, (row, name) => {
    // Same default as the replay of a single quantity edit.
    const quantityType = row.quantityType ?? QuantityType.Count;
    if (typeof row.value !== 'number' || !isMember(QuantityType, quantityType)) return undefined;
    return {
      name,
      value: row.value,
      quantityType,
      ...(typeof row.unit === 'string' && { unit: row.unit }),
    };
  });
}

function readRows<T>(rows: readonly unknown[], setName: string, read: (row: Record<string, unknown>, name: string) => T | undefined): T[] {
  const result: T[] = [];
  for (const row of rows) {
    const parsed = isRecord(row) && typeof row.name === 'string' ? read(row, row.name) : undefined;
    if (parsed !== undefined) result.push(parsed);
  }
  if (result.length < rows.length) {
    console.warn(`[applyMutations] Skipped ${rows.length - result.length} malformed row(s) of created set "${setName}"`);
  }
  return result;
}

/** Whether a type number from a file is one of a numeric enum's members. */
function isMember(members: Record<number, string>, value: unknown): value is number {
  return typeof value === 'number' && typeof members[value] === 'string';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPropertyValue(value: unknown): value is PropertyValue {
  if (Array.isArray(value)) return value.every(isPropertyValue);
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}
