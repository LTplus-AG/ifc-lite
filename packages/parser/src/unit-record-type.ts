/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The `UnitType` that a unit record states about itself. */

// Unit records whose UnitType is attribute 1. Anything else falls through to the strict walk.
const TYPED_UNITS = new Set(['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT']);

export const cleanEnum = (v: unknown): string | null =>
  typeof v === 'string' ? v.replace(/\./g, '').trim().toUpperCase() : null;

type UnitRecord = { readonly type: string; readonly attributes: readonly unknown[] };

/** The unit type a unit record states, `null` when it states none. */
export function statedUnitType(unit: UnitRecord | null): string | null {
  return unit && TYPED_UNITS.has(unit.type.toUpperCase()) ? cleanEnum(unit.attributes?.[1]) : null;
}

/** Whether a unit record says that it is of none of these unit types. */
export function isOtherUnit(unit: UnitRecord | null, types: ReadonlySet<string>): boolean {
  const kind = unit?.type.toUpperCase() === 'IFCMONETARYUNIT' ? 'MONETARYUNIT' : statedUnitType(unit);
  return !!kind && !types.has(kind);
}
