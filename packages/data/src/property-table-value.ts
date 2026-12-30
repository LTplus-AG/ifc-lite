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
type NumberColumns = Pick<PropertyTableColumns, 'valueReal' | 'valueString'>;

/** `StringTable.NULL_INDEX` as a `Uint32Array` holds it. */
const NULL_SLOT = 0xffffffff;

/**
 * Store a Real or Integer row without a value. Neither numeric column can hold
 * null, and 0 is a value (#15629), so the row names the null text and its double
 * is NaN. No other row has both: a bounded display is NaN with a real text slot.
 */
export function writeNullNumber(columns: NumberColumns, idx: number): void {
  columns.valueString[idx] = NULL_SLOT;
  columns.valueReal[idx] = NaN;
}

function isNullNumber(columns: NumberColumns, idx: number): boolean {
  return columns.valueString[idx] === NULL_SLOT && Number.isNaN(columns.valueReal[idx]);
}

/**
 * Store an Integer row. `valueInt` is 32 bits wide, so an integer outside it
 * goes to `valueReal`, and one a double cannot hold either keeps its digits
 * in `valueString` (#14585). Assigned to `valueInt`, it would wrap around.
 */
export function writeIntegerColumns(columns: IntegerColumns, idx: number, value: PropertyValue, strings: StringTable): void {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    writeNullNumber(columns, idx);
    return;
  }
  const digits = largeIntegerDigits(value);
  if (digits !== null) columns.valueString[idx] = strings.intern(digits);
  else if (Number.isInteger(value) && value !== ((value as number) | 0)) columns.valueReal[idx] = value as number;
  else columns.valueInt[idx] = value as number;
}

function readIntegerDigits(si: number, strings: StringTable): string | null {
  return si > 0 && si < strings.count ? largeIntegerDigits(strings.get(si)) : null;
}

/** Read what {@link writeIntegerColumns} stored: a number, or the digits as text beyond 2^53. */
export function readIntegerColumns(columns: IntegerColumns, idx: number, strings: StringTable): number | string {
  const digits = readIntegerDigits(columns.valueString[idx], strings);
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
    case PropertyValueType.Real: {
      if (isNullNumber(table, idx)) return null;
      const si = table.valueString[idx];
      if (Number.isNaN(table.valueReal[idx]) && si > 0 && si < strings.count) return strings.get(si);
      return readIntegerDigits(si, strings) ?? table.valueReal[idx];
    }
    case PropertyValueType.Integer:
      return isNullNumber(table, idx) ? null : readIntegerColumns(table, idx, strings);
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

/** A number to compare exactly: a double, or the integer that the digits of a numeric property name. */
function comparableNumber(value: PropertyValue, numeric: boolean): number | bigint | null {
  if (typeof value === 'number') return value;
  const digits = numeric ? largeIntegerDigits(value) : null;
  return digits === null ? null : BigInt(digits);
}

/**
 * Compare a stored property value against a filter value. The single
 * definition of `whereProperty` / `findByProperty` semantics: same-type only
 * (no coercion, so `'60' = 60` is false), `null` on either side never matches
 * (including `!=`), `==` aliases `=`, and `contains` / `startsWith` are
 * string-only.
 *
 * An integer beyond 2^53 is held as its digits (#14585). `propType` says that
 * the stored value is a number, and then such digits, on either side, compare
 * as the exact integer they name: with a number (the double itself, also a
 * fraction), or with other digits. Without `propType`, or for a text type,
 * digits are text.
 *
 * Every *store-level* property filter routes through here — the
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
export function comparePropertyValues(propValue: PropertyValue, operator: string, value: PropertyValue, propType?: PropertyValueType): boolean {
  if (propValue === null || value === null) return false;

  // An IfcNumericMeasure reads as Real, and may hold such digits too.
  const numeric = propType === PropertyValueType.Integer || propType === PropertyValueType.Real;
  const left = comparableNumber(propValue, numeric), right = comparableNumber(value, numeric);
  if (left !== null && right !== null) {
    // JavaScript orders a bigint and a number by their exact values, but `===` is false for every such pair.
    const equal = left >= right && !(left > right);
    switch (operator) {
      case '>=':
        return left >= right;
      case '>':
        return left > right;
      case '<=':
        return left <= right;
      case '<':
        return left < right;
      case '=':
      case '==':
        return equal;
      case '!=':
        return !equal;
    }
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
