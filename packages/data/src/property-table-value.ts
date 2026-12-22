/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Value reading and comparison helpers for columnar `PropertyTable`.
 */

import { largeIntegerDigits } from './large-integer.js';
import type { StringTable } from './string-table.js';
import { PropertyValueType } from './types.js';
import type { PropertyTableColumns, PropertyValue } from './property-table.js';

/**
 * List-value parse failures are per-property on a hot read path, so the
 * warning is latched: a corrupt table would otherwise emit one line per row.
 */
let listParseWarningShown = false;

/** @internal test seam — reset the once-per-process list-parse warning latch. */
export function __resetListParseWarningLatch(): void {
  listParseWarningShown = false;
}

function warnListParseFailureOnce(listStr: string, err: unknown): void {
  if (listParseWarningShown) return;
  listParseWarningShown = true;
  console.warn(
    `[data] property list value is not valid JSON; reporting an empty list ` +
      `(further occurrences suppressed). value=${JSON.stringify(listStr.slice(0, 120))}`,
    err,
  );
}

type IntegerColumns = Pick<PropertyTableColumns, 'valueInt' | 'valueReal' | 'valueString'>;

/**
 * Store an Integer row. `valueInt` is 32 bits wide, so an integer outside it
 * goes to `valueReal`, and one a double cannot hold either keeps its digits
 * in `valueString` (#14585). Assigned to `valueInt`, it would wrap around.
 */
export function writeIntegerColumns(columns: IntegerColumns, idx: number, value: PropertyValue, strings: StringTable): void {
  const digits = largeIntegerDigits(value);
  if (digits !== null) columns.valueString[idx] = strings.intern(digits);
  else if (Number.isInteger(value) && value !== ((value as number) | 0)) columns.valueReal[idx] = value as number;
  else columns.valueInt[idx] = value as number;
}

/** Read what {@link writeIntegerColumns} stored: a number, or the digits as text beyond 2^53. */
export function readIntegerColumns(columns: IntegerColumns, idx: number, strings: StringTable): number | string {
  const si = columns.valueString[idx];
  const digits = si > 0 && si < strings.count ? largeIntegerDigits(strings.get(si)) : null;
  if (digits !== null) return digits;
  const wide = columns.valueReal[idx];
  return Number.isInteger(wide) && wide !== (wide | 0) ? wide : columns.valueInt[idx];
}

/** Decode a single row's value from a `PropertyTable` using its string table. */
export function getPropertyValue(
  table: PropertyTableColumns,
  idx: number,
  strings: StringTable,
): PropertyValue {
  const type = table.propType[idx];

  switch (type) {
    case PropertyValueType.String:
    case PropertyValueType.Label:
    case PropertyValueType.Identifier:
    case PropertyValueType.Text:
    case PropertyValueType.Enum: {
      const si = table.valueString[idx];
      return si >= 0 && si < strings.count ? strings.get(si) : null;
    }
    case PropertyValueType.Real:
      return table.valueReal[idx];
    case PropertyValueType.Integer:
      return readIntegerColumns(table, idx, strings);
    case PropertyValueType.Boolean:
    case PropertyValueType.Logical: {
      const boolVal = table.valueBool[idx];
      return boolVal === 255 ? null : boolVal === 1;
    }
    case PropertyValueType.List: {
      // Same NULL handling as the string branch above: `valueString` is a
      // Uint32Array, so the -1 sentinel wraps to 4294967295 and `strings.get`
      // answers '' for it. Without this guard a NULL list property came back
      // as `[]` — an empty list is a value, and the silent catch below made
      // that indistinguishable from a real one.
      const si = table.valueString[idx];
      if (!(si >= 0 && si < strings.count)) return null;
      const listStr = strings.get(si);
      if (listStr === '') return null;
      try {
        return JSON.parse(listStr);
      } catch (err) {
        warnListParseFailureOnce(listStr, err);
        return [];
      }
    }
    default:
      return null;
  }
}

/**
 * Compare a stored property value against a filter value. The single
 * definition of `whereProperty` / `findByProperty` semantics: same-type only
 * (no coercion, so `'60' = 60` is false), `null` on either side never matches
 * (including `!=`), `==` aliases `=`, and `contains` / `startsWith` are
 * string-only. Every *store-level* property filter routes through here — the
 * indexed table, the on-demand fallback in `@ifc-lite/query`, the
 * cache-restored and server-converted tables — so the same query cannot answer
 * differently on different stores.
 *
 * Deliberately NOT routed through here: `ifc-lite query --where`
 * (`packages/cli/src/commands/query.ts`). Its values arrive from argv as
 * strings, so it coerces (`String(a) === String(b)`, `Number(a) > Number(b)`)
 * and normalises IFC booleans (`.T.`/`'true'`); it also adds an `exists`
 * operator and is first-match rather than any-match. Same-type-only semantics
 * would make every numeric CLI filter match nothing, so unifying it is a
 * behaviour change for CLI users and out of scope here.
 */
export function comparePropertyValues(propValue: PropertyValue, operator: string, value: PropertyValue): boolean {
  if (propValue === null || value === null) return false;

  if (typeof propValue === 'number' && typeof value === 'number') {
    switch (operator) {
      case '>=':
        return propValue >= value;
      case '>':
        return propValue > value;
      case '<=':
        return propValue <= value;
      case '<':
        return propValue < value;
      case '=':
      case '==':
        return propValue === value;
      case '!=':
        return propValue !== value;
    }
  }

  // An integer beyond 2^53 is held as its digits. Against a number it compares as one, and two of them compare exactly.
  const digits = largeIntegerDigits(propValue), otherDigits = largeIntegerDigits(value);
  if ((digits !== null && typeof value === 'number') || (otherDigits !== null && typeof propValue === 'number')) {
    return comparePropertyValues(Number(propValue), operator, Number(value));
  }
  if (digits !== null && otherDigits !== null && /^[<>]=?$/.test(operator)) {
    const difference = BigInt(digits) - BigInt(otherDigits);
    return comparePropertyValues(difference < 0n ? -1 : difference > 0n ? 1 : 0, operator, 0);
  }

  if (typeof propValue === 'string' && typeof value === 'string') {
    switch (operator) {
      case '=':
      case '==':
        return propValue === value;
      case '!=':
        return propValue !== value;
      case 'contains':
        return propValue.includes(value);
      case 'startsWith':
        return propValue.startsWith(value);
    }
  }

  if (typeof propValue === 'boolean' && typeof value === 'boolean') {
    switch (operator) {
      case '=':
      case '==':
        return propValue === value;
      case '!=':
        return propValue !== value;
    }
  }

  return false;
}
