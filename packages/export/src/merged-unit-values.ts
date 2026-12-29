/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a model holds any value that is read in one of its project's units,
 * for `merged-unit-verdict.ts`. Twin of
 * `rust/export/src/merged/unit_values.rs`.
 *
 * It errs towards "yes": a value with a unit of its own, a parameter on a spline
 * and a record that cannot be split all count.
 */

import { asSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import { getCompleteEntityIndex } from './entity-iteration.js';
import { singleRef } from './merged-empty-containers-refs.js';
import { readStepSlots } from './step-argument-parser.js';
import { holdsValue } from './step-comment-skip.js';
import { attrBaseType, getEntityLengthPlan, isRescaleExcluded, sourceAttributes } from './unit-normalize.js';

/** The compared units besides length, which every model has values in, by `UnitType` token. */
export type ValueUnit = 'PLANEANGLEUNIT' | 'AREAUNIT' | 'VOLUMEUNIT';

/** The typed values of a SELECT slot or property in each unit. A trimmed arc's parameters are angles. */
const TYPED_VALUES: Readonly<Record<ValueUnit, RegExp>> = {
  PLANEANGLEUNIT: /IFCPLANEANGLEMEASURE|IFCPOSITIVEPLANEANGLEMEASURE|IFCPARAMETERVALUE/i,
  AREAUNIT: /IFCAREAMEASURE/i,
  VOLUMEUNIT: /IFCVOLUMEMEASURE/i,
};
/** Their parameters or points are angles unless their basis, the first attribute, is straight or flat. */
const CURVES_ON_A_BASIS = new Set(['IFCTRIMMEDCURVE', 'IFCPCURVE']);
const STRAIGHT_BASES = new Set(['IFCLINE', 'IFCPLANE']);
/** Alignment segments of IFC4X1, whose attributes no schema registry here lists: a start point, then a direction. */
export const SEGMENTS_2D: readonly string[] = ['IFCCIRCULARARCSEGMENT2D', 'IFCLINESEGMENT2D', 'IFCTRANSITIONCURVESEGMENT2D'];
const ANGLE_TYPES = new Set(['IfcPlaneAngleMeasure', 'IfcPositivePlaneAngleMeasure', 'IfcParameterValue']);

/**
 * The attribute indices of `typeUpper` that hold a bare angle or curve parameter.
 * A list of parameters holds a spline's knots, a normal or a texture coordinate.
 */
export function getAngleSlots(typeUpper: string, legacySchema?: 'IFC2X3'): number[] {
  if (isRescaleExcluded(typeUpper)) return [];
  if (SEGMENTS_2D.includes(typeUpper)) return [1];
  const attributes = sourceAttributes(typeUpper, legacySchema);
  // Types only IFC4X3 has, such as an alignment segment.
  return (attributes?.length || legacySchema ? attributes ?? [] : sourceAttributes(typeUpper, 'IFC4X3') ?? []).flatMap((attribute, i) => {
    const { base, isList } = attrBaseType(attribute.type, attribute);
    return ANGLE_TYPES.has(base) && !(isList && base === 'IfcParameterValue') ? [i] : [];
  });
}

const answers = new WeakMap<IfcDataStore, Map<ValueUnit, boolean>>();

/** Whether any record of the model holds a value in `unitType`, apart from the records that define units. */
export function holdsValueIn(dataStore: IfcDataStore, unitType: ValueUnit): boolean {
  let known = answers.get(dataStore);
  if (!known) answers.set(dataStore, (known = new Map()));
  let answer = known.get(unitType);
  if (answer === undefined) known.set(unitType, (answer = findValue(dataStore, unitType)));
  return answer;
}

function findValue(dataStore: IfcDataStore, unitType: ValueUnit): boolean {
  if (!dataStore.source) return false;
  const source = asSourceBytes(dataStore.source);
  const legacySchema = dataStore.schemaVersion === 'IFC2X3' ? 'IFC2X3' : undefined;
  const slotsByType = new Map<string, readonly number[]>();
  const slotsOf = (type: string): readonly number[] => {
    let slots = slotsByType.get(type);
    if (slots === undefined) {
      const plan = getEntityLengthPlan(type, legacySchema);
      slots = unitType === 'PLANEANGLEUNIT' ? getAngleSlots(type, legacySchema) : unitType === 'AREAUNIT' ? plan.areaIdx : plan.volumeIdx;
      slotsByType.set(type, slots);
    }
    return slots;
  };
  const index = getCompleteEntityIndex(dataStore);
  for (const [, { type, byteOffset, byteLength }] of index) {
    const typeUpper = type.toUpperCase();
    if (isRescaleExcluded(typeUpper)) continue;
    const text = source.decodeUtf8(byteOffset, byteOffset + byteLength);
    // The points of a curve on a cylinder are pairs of an angle and a length, without a type.
    if (TYPED_VALUES[unitType].test(text) || (unitType === 'PLANEANGLEUNIT' && typeUpper === 'IFCPCURVE')) {
      const basis = CURVES_ON_A_BASIS.has(typeUpper) ? singleRef(readStepSlots(text)?.slots[0] ?? '') : null;
      if (basis === null || !STRAIGHT_BASES.has(index.get(basis)?.type.toUpperCase() ?? '')) return true;
    }
    const indices = slotsOf(typeUpper);
    if (indices.length === 0) continue;
    const slots = readStepSlots(text)?.slots;
    if (!slots || indices.some(i => holdsValue(slots[i] ?? '$'))) return true;
  }
  return false;
}
