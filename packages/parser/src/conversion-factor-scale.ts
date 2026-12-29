/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SI scale of an `IfcConversionBasedUnit`'s `ConversionFactor`, for a length
 * and for a plane angle. Twin of `conversion_factor_scale` and `component_scale`
 * in rust/core/src/units.rs.
 */

import { isDecodedTyped } from './decoded-step-kind.js';
import { EntityExtractor, isCompleteNumericAttribute } from './entity-extractor.js';
import { reportedRecords } from './record-width.js';
import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';
import { CONVERSION_BASED_UNIT_FACTORS, siPrefixScale } from './unit-extractor.js';

/**
 * A record of the unit chain. Its attributes give the reference `#5` and the number `5` alike, and so the enumeration
 * `.MILLI.` and the text `'.MILLI.'`; `isRef`, `isNum`, `refsAt` and `enums` tell them apart.
 */
interface UnitRecord {
  type: string;
  attributes: unknown[];
  isRef(index: number): boolean;
  isNum(index: number): boolean;
  /** The entities that a list names. */
  refsAt(index: number): number[];
  /** The attributes that are enumerations. */
  enums: readonly number[];
}

export type UnitRecordReader = (id: number | undefined) => UnitRecord | undefined;

export function unitRecordReader(
  source: Uint8Array | IfcSourceBytes,
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined } },
): UnitRecordReader {
  const bytes = asSourceBytes(source);
  const reported = reportedRecords(source);
  const extractor = new EntityExtractor(source);
  return id => {
    // @raw-entity-enumeration-ok read a record that the parsed project's unit assignment names
    const ref = id === undefined ? undefined : entityIndex.byId.get(id);
    if (!ref) return undefined;
    const entity = extractor.extractEntity(ref);
    return entity ? {
      type: entity.type,
      attributes: entity.attributes,
      isRef: i => extractor.isReference(ref, i),
      isNum: i => isCompleteNumericAttribute(bytes, reported, ref, i),
      refsAt: i => extractor.referencesInList(ref, i),
      enums: entity.enumAttrIndices ?? [],
    } : undefined;
  };
}

/** The entity that attribute `index` names; a number names none. */
export function referenceAt(record: UnitRecord | undefined, index: number): number | undefined {
  const id = record?.attributes[index];
  return typeof id === 'number' && record?.isRef(index) ? id : undefined;
}

/** The unit types geometry is built with. */
type GeometryUnitType = 'LENGTHUNIT' | 'PLANEANGLEUNIT';

/** Told of an SI prefix that IFC does not define, and of the IfcSIUnit that has it. */
type UnknownPrefixSink = (prefix: string, unitId: number) => void;

/** How many conversion-based units a UnitComponent chain may name; `MAX_COMPONENT_DEPTH` in Rust. */
const MAX_COMPONENT_DEPTH = 8;

/** The enumeration at attribute `index` (`.LengthUnit.`) without its dots, in upper case; a text or a number is none. */
export function enumAt(record: UnitRecord | undefined, index: number): string | undefined {
  const token = record?.enums.includes(index) ? record.attributes[index] : undefined;
  return typeof token === 'string' ? token.replace(/\./g, '').toUpperCase() : undefined;
}

/** The exact ratio of a conversion-based length unit the name table knows. */
export const namedLengthFactor = (name: unknown): number | undefined =>
  typeof name === 'string' ? CONVERSION_BASED_UNIT_FACTORS[name.toUpperCase()] : undefined;

/** Require a complete numeric token. A reference, quoted number or missing value cannot establish a zero offset. */
function numericValue(record: UnitRecord | undefined, index: number): number | undefined {
  let value = record?.attributes[index];
  while (isDecodedTyped(value)) value = value[1];
  return typeof value === 'number' && Number.isFinite(value) && record?.isNum(index) ? value : undefined;
}

function conversionValue(measure: UnitRecord | undefined): number {
  const value = numericValue(measure, 0);
  return value !== undefined && value > 0 ? value : 0;
}

/** Classify before consulting even a familiar name. Only a ratio can scale geometry (#15457). */
export function lengthConversion(unit: UnitRecord): 'ratio' | 'unsupported' | undefined {
  if (enumAt(unit, 1) !== 'LENGTHUNIT') return undefined;
  switch (unit.type) {
    case 'IFCCONVERSIONBASEDUNIT': return 'ratio';
    case 'IFCCONVERSIONBASEDUNITWITHOFFSET':
      return numericValue(unit, 4) === 0 && referenceAt(unit, 3) !== undefined ? 'ratio' : 'unsupported';
    case 'IFCCONTEXTDEPENDENTUNIT': return 'unsupported';
    default: return undefined;
  }
}

/**
 * The SI scale of a conversion factor's UnitComponent: an IfcSIUnit, or an IfcConversionBasedUnit of the same type (a
 * chain of 66 FOOT, a minute of 1/60 DEGREE), followed by its own factor. A length is read by its name first; angles
 * have no name table. `undefined` for a chain that ends anywhere else, loops or passes the cap; 0 when a unit of the
 * chain has an unusable factor ({@link conversionValue}).
 */
function componentScale(
  read: UnitRecordReader, measure: UnitRecord | undefined, unitType: GeometryUnitType, onUnknownPrefix: UnknownPrefixSink, depth = 0,
): number | undefined {
  const isLength = unitType === 'LENGTHUNIT';
  const id = referenceAt(measure, 1);
  const unit = read(id);
  if (id !== undefined && unit?.type === 'IFCSIUNIT') {
    // An SI unit of another kind is not followed: refused for a length, ignored for an angle.
    return enumAt(unit, 1) === unitType
      ? siPrefixScale(enumAt(unit, 2), prefix => onUnknownPrefix(prefix, id)) : undefined;
  }
  if (!unit) return undefined;
  if (isLength) {
    const kind = lengthConversion(unit);
    if (kind === 'unsupported') return 0;
    if (kind !== 'ratio') return undefined;
  } else if (unit.type !== 'IFCCONVERSIONBASEDUNIT' || enumAt(unit, 1) !== unitType) return undefined;
  if (depth >= MAX_COMPONENT_DEPTH) return undefined;
  const known = isLength ? namedLengthFactor(unit.attributes[2]) : undefined;
  if (known !== undefined) return known;
  const own = read(referenceAt(unit, 3));
  const value = conversionValue(own);
  if (value === 0) return 0;
  const component = componentScale(read, own, unitType, onUnknownPrefix, depth + 1);
  return component === undefined ? undefined : value * component;
}

/**
 * The SI scale of the `IfcMeasureWithUnit` that `factorRef` names, or `undefined` when it is unusable: its own value or
 * that of a unit its chain names is not a positive finite number, or the product is not. `'unfollowed'` when a length is
 * given in a unit that cannot be followed to metres (#15458); such an angle is taken as in radians. An SI prefix that
 * IFC does not define is left out and goes to `onUnknownPrefix`.
 */
export function conversionFactorScale(
  read: UnitRecordReader, factorRef: number, unitType: GeometryUnitType, onUnknownPrefix: UnknownPrefixSink,
): number | 'unfollowed' | undefined {
  const measure = read(factorRef);
  const value = conversionValue(measure);
  if (value === 0) return undefined;
  const component = componentScale(read, measure, unitType, onUnknownPrefix);
  if (component === undefined && unitType === 'LENGTHUNIT') return 'unfollowed';
  const scale = value * (component ?? 1.0);
  return Number.isFinite(scale) && scale > 0 ? scale : undefined;
}
