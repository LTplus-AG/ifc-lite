/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SI scale of an `IfcConversionBasedUnit`'s `ConversionFactor`, for a length
 * and for a plane angle. Twin of `conversion_factor_scale` and `component_scale`
 * in rust/core/src/units.rs.
 */

import { CONVERSION_BASED_UNIT_FACTORS, SI_PREFIX_MULTIPLIERS } from './unit-extractor.js';

export type UnitRecordReader = (id: number) => { type: string; attributes?: unknown[] } | null;

/** The unit types geometry is built with. */
type GeometryUnitType = 'LENGTHUNIT' | 'PLANEANGLEUNIT';

/** How many conversion-based units a UnitComponent chain may name; `MAX_COMPONENT_DEPTH` in Rust. */
const MAX_COMPONENT_DEPTH = 8;

/** An enumeration token (`.LengthUnit.`) without its dots, in upper case; empty for anything else. */
export const enumToken = (attr: unknown): string =>
  typeof attr === 'string' ? attr.replace(/\./g, '').toUpperCase() : '';

/** The exact ratio of a conversion-based length unit the name table knows. */
export const namedLengthFactor = (name: unknown): number | undefined =>
  typeof name === 'string' ? CONVERSION_BASED_UNIT_FACTORS[name.toUpperCase()] : undefined;

/** A bare or typed (`['IFCLENGTHMEASURE', 0.3048]`) ValueComponent, or 0 for one that is not a positive finite number. */
function conversionValue(attr: unknown): number {
  const value = Array.isArray(attr) && attr.length === 2 ? attr[1] : attr;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The SI scale of a conversion factor's UnitComponent: an IfcSIUnit, or an IfcConversionBasedUnit of the same type (a
 * chain of 66 FOOT, a minute of 1/60 DEGREE), followed by its own factor. A length is read by its name first; angles
 * have no name table. `undefined` for anything else and for a chain past the cap; 0 when a unit of the chain has an
 * unusable factor ({@link conversionValue}).
 */
function componentScale(read: UnitRecordReader, ref: unknown, unitType: GeometryUnitType, depth = 0): number | undefined {
  const isLength = unitType === 'LENGTHUNIT';
  const unit = typeof ref === 'number' ? read(ref) : null;
  const attrs = unit?.attributes ?? [];
  const sameType = enumToken(attrs[1]) === unitType;
  if (unit?.type.toUpperCase() === 'IFCSIUNIT') {
    // An angle in a prefixed SI unit of another kind keeps its value.
    return isLength || sameType ? SI_PREFIX_MULTIPLIERS[enumToken(attrs[2])] ?? 1.0 : undefined;
  }
  if (unit?.type.toUpperCase() !== 'IFCCONVERSIONBASEDUNIT' || depth >= MAX_COMPONENT_DEPTH || !sameType) return undefined;
  const known = isLength ? namedLengthFactor(attrs[2]) : undefined;
  if (known !== undefined) return known;
  const measure = typeof attrs[3] === 'number' ? read(attrs[3])?.attributes ?? [] : [];
  const value = conversionValue(measure[0]);
  if (value === 0) return 0;
  const component = componentScale(read, measure[1], unitType, depth + 1);
  return component === undefined ? undefined : value * component;
}

/**
 * The SI scale of the `IfcMeasureWithUnit` that `factorRef` names, or `undefined` when it is unusable: its own value or
 * that of a unit its chain names is not a positive finite number, or the product is not. A component that cannot be
 * followed is taken as the SI base unit.
 */
export function conversionFactorScale(read: UnitRecordReader, factorRef: number, unitType: GeometryUnitType): number | undefined {
  const measure = read(factorRef)?.attributes ?? [];
  const value = conversionValue(measure[0]);
  const scale = value === 0 ? 0 : value * (componentScale(read, measure[1], unitType) ?? 1.0);
  return Number.isFinite(scale) && scale > 0 ? scale : undefined;
}
