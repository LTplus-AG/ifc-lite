/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AGS 4 `UNIT` and `TYPE` row interpretation:
 * - Converts AGS 4 length units to SI metres for IFC4X3 geometry and length measures.
 * - Refuses unrecognized non-empty length units on geometry/depth columns instead
 *   of silently mis-scaling coordinates or layer thicknesses.
 * - Converts AGS 4 typed fields (`0DP`, `2DP`, `3SF`, `2SCI`, `YN`, `MC`, `X`, ...)
 *   into typed IFC `PropertyDef` entries without losing precision or unit metadata.
 */

import type { PropertyDef } from '../types.js';
import { Ags4Error, type Ags4Warning } from './types.js';

const LENGTH_UNIT_FACTORS: ReadonlyMap<string, number> = new Map([
  ['m', 1],
  ['metre', 1],
  ['metres', 1],
  ['meter', 1],
  ['meters', 1],
  ['mod', 1],
  ['maod', 1],
  ['masl', 1],
  ['mbgl', 1],
  ['m od', 1],
  ['m aod', 1],
  ['m asl', 1],
  ['m bgl', 1],
  ['m above datum', 1],
  ['m below ground', 1],
  ['m below ground level', 1],
  ['mm', 0.001],
  ['millimetre', 0.001],
  ['millimetres', 0.001],
  ['millimeter', 0.001],
  ['millimeters', 0.001],
  ['cm', 0.01],
  ['centimetre', 0.01],
  ['centimetres', 0.01],
  ['centimeter', 0.01],
  ['centimeters', 0.01],
  ['km', 1000],
  ['kilometre', 1000],
  ['kilometres', 1000],
  ['kilometer', 1000],
  ['kilometers', 1000],
  ['ft', 0.3048],
  ['foot', 0.3048],
  ['feet', 0.3048],
  ['ftod', 0.3048],
  ['ft od', 0.3048],
  ['ft bgl', 0.3048],
  ['ftbgl', 0.3048],
  ['in', 0.0254],
  ['inch', 0.0254],
  ['inches', 0.0254],
]);

/** Normalize an AGS 4 unit label for case- and whitespace-insensitive matching. */
function normalizeUnitKey(unit: string): string {
  return unit.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Return the scale factor converting `unit` to SI metres, or `null` when `unit`
 * is empty or not a recognized length unit.
 */
export function lengthUnitToMetersFactor(unit: string): number | null {
  const key = normalizeUnitKey(unit);
  if (key === '') return null;
  return LENGTH_UNIT_FACTORS.get(key) ?? null;
}

/** Parse a finite numeric string from an AGS 4 cell or throw `Ags4Error('INVALID_NUMBER')`. */
export function parseAgs4Number(
  rawValue: string,
  context: { group: string; heading: string; line?: number },
): number {
  const atLine = context.line !== undefined ? ` at line ${context.line}` : '';
  const trimmed = rawValue.trim();
  if (trimmed === '') {
    throw new Ags4Error(
      'INVALID_NUMBER',
      `${context.group}.${context.heading}${atLine} is empty where a number was required`,
      { group: context.group, line: context.line },
    );
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Ags4Error(
      'INVALID_NUMBER',
      `${context.group}.${context.heading}${atLine} value "${rawValue}" is not a finite number`,
      { group: context.group, line: context.line },
    );
  }
  return value;
}

/**
 * Parse a numeric length from an AGS 4 field and convert it to SI metres using
 * the group's `UNIT` row.
 *
 * - Empty unit: assumes metres (`factor = 1`) and records a one-time warning.
 * - Unknown non-empty unit: throws `Ags4Error('UNSUPPORTED_UNIT')`.
 */
export function convertLengthToMeters(
  rawValue: string,
  unit: string,
  context: { group: string; heading: string; line?: number },
  warnings?: Ags4Warning[],
  warnedUnits?: Set<string>,
): number {
  const value = parseAgs4Number(rawValue, context);
  const trimmedUnit = unit.trim();
  if (trimmedUnit === '') {
    const warnKey = `${context.group}.${context.heading}`;
    if (warnings && (!warnedUnits || !warnedUnits.has(warnKey))) {
      warnedUnits?.add(warnKey);
      warnings.push({
        code: 'AGS4_ASSUMED_METRE_UNIT',
        group: context.group,
        line: context.line,
        message:
          `${context.group}.${context.heading} has an empty UNIT cell; assuming metres (m).`,
      });
    }
    return value;
  }
  const factor = lengthUnitToMetersFactor(trimmedUnit);
  if (factor === null) {
    const atLine = context.line !== undefined ? ` at line ${context.line}` : '';
    throw new Ags4Error(
      'UNSUPPORTED_UNIT',
      `${context.group}.${context.heading}${atLine} declares unsupported length unit "${unit}"`,
      { group: context.group, line: context.line },
    );
  }
  return value * factor;
}

const NUMERIC_AGS_TYPE_RE = /^(?:\d+DP|\d+SF|\d+SCI|MC)$/i;

/** True if an AGS 4 `TYPE` token represents a numeric field (`0DP`, `2DP`, `3SF`, `2SCI`, `MC`). */
export function isNumericAgs4Type(agsType: string): boolean {
  return NUMERIC_AGS_TYPE_RE.test(agsType.trim());
}

/** True if an AGS 4 `TYPE` token represents a zero-decimal integer field (`0DP`). */
export function isIntegerAgs4Type(agsType: string): boolean {
  return agsType.trim().toUpperCase() === '0DP';
}

/**
 * Convert an AGS 4 cell value to a typed `PropertyDef`, honouring the column's
 * `TYPE` row (and choosing `IfcText` over `IfcLabel` when a string exceeds 255
 * characters so STEP `IfcLabel` length limits are respected).
 *
 * Non-length numeric values keep their authored numeric magnitude as `IfcReal`
 * or `IfcInteger` (rather than emitting an unscaled SI measure like `kPa` as
 * `IfcPressureMeasure` in Pascals) so reopening the file never distorts units.
 */
export function ags4FieldToPropertyDef(
  name: string,
  rawValue: string,
  unit: string,
  agsType: string,
): PropertyDef {
  const trimmed = rawValue.trim();
  const typeUpper = agsType.trim().toUpperCase();

  if (typeUpper === 'YN') {
    const upperVal = trimmed.toUpperCase();
    if (upperVal === 'Y' || upperVal === 'YES' || upperVal === 'TRUE' || upperVal === '1') {
      return { Name: name, NominalValue: true, Type: 'IfcBoolean' };
    }
    if (upperVal === 'N' || upperVal === 'NO' || upperVal === 'FALSE' || upperVal === '0') {
      return { Name: name, NominalValue: false, Type: 'IfcBoolean' };
    }
  }

  if (isNumericAgs4Type(typeUpper)) {
    const parsed = Number(trimmed);
    if (trimmed !== '' && Number.isFinite(parsed)) {
      if (isIntegerAgs4Type(typeUpper) && Number.isInteger(parsed)) {
        return { Name: name, NominalValue: parsed, Type: 'IfcInteger' };
      }
      // Only emit `IfcLengthMeasure` when the unit is strictly metres (`factor === 1`)
      // so the numeric value agrees with the IFC project's METRE unit assignment.
      const factor = lengthUnitToMetersFactor(unit);
      if (factor === 1) {
        return { Name: name, NominalValue: parsed, Type: 'IfcLengthMeasure' };
      }
      return { Name: name, NominalValue: parsed, Type: 'IfcReal' };
    }
  }

  return {
    Name: name,
    NominalValue: rawValue,
    Type: rawValue.length > 255 ? 'IfcText' : 'IfcLabel',
  };
}
