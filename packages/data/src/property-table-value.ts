/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Value reading and comparison helpers for columnar `PropertyTable`.
 */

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
      return table.valueInt[idx];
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
