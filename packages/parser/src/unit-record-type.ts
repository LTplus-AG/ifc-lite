/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The `UnitType` that a unit record states about itself. */

// Unit records whose UnitType is attribute 1. Anything else falls through to the strict walk.
const TYPED_UNITS = new Set(['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCCONTEXTDEPENDENTUNIT', 'IFCDERIVEDUNIT']);

export const cleanEnum = (v: unknown): string | null =>
  typeof v === 'string' ? v.replace(/\./g, '').trim().toUpperCase() : null;

/** Whether a unit record says that it is of none of these unit types. */
export function isOtherUnit(unit: { readonly type: string; readonly attributes: readonly unknown[] } | null, types: ReadonlySet<string>): boolean {
  const type = unit?.type.toUpperCase();
  const kind = type && TYPED_UNITS.has(type) ? cleanEnum(unit?.attributes[1]) : null;
  return type === 'IFCMONETARYUNIT' || (!!kind && !types.has(kind));
}
