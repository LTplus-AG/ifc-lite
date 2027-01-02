/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared single-valued and unit-aware helpers for `aggregate` and `compare`
 * checks (#15611, #15612).
 */

import type { FailureReasonCode } from '@ifc-lite/ids';
import type { NumericOp } from '../filter/filter-operator-types.js';
import { numericOpMatches } from '../filter/filter-ops.js';
import { offsetToSi, type OffsetUnit } from '../filter/offset-unit.js';
import type { SubjectValue } from '../filter/read-subject.js';
import type { AggregateRequirement } from '../rule-set/rule-set.js';
import type { ValidationOpts } from './rule-engine-requirements.js';

export interface AggregateAccumulator {
  count: number;
  sum: number;
  min: number;
  max: number;
  units: Set<string>;
  hasUnitless: boolean;
  unreadableUnit: boolean;
  dimensions: Set<string>;
  /** Scale and zero point of each unit, to 12 digits: two units can have one name, and two files can write one unit with different digits. */
  conversions: Set<string>;
  ambiguous: boolean;
  skipped: number;
  keyLabel: string;
  members: { modelId: string; expressId: number }[];
}

export function newAggregateAccumulator(keyLabel: string): AggregateAccumulator {
  return {
    count: 0, sum: 0, min: Infinity, max: -Infinity,
    units: new Set(), hasUnitless: false, unreadableUnit: false,
    dimensions: new Set(), conversions: new Set(), ambiguous: false,
    skipped: 0, keyLabel, members: [],
  };
}

export interface ScalarSample {
  value: number;
  unit: string | undefined;
  siScale: number | undefined;
  /** Instead of `siScale` for a unit with its own zero point (°C, °F). */
  offsetUnit?: OffsetUnit;
  dimension: string | undefined;
}

export function recordAggregateSample(acc: AggregateAccumulator, sample: ScalarSample): void {
  acc.count++;
  acc.sum += sample.value;
  if (sample.value < acc.min) acc.min = sample.value;
  if (sample.value > acc.max) acc.max = sample.value;
  const { scale, offset } = sample.offsetUnit ?? { scale: sample.siScale, offset: 0 };
  if (Number.isNaN(scale)) acc.unreadableUnit = true;
  else if (scale !== undefined && Number.isFinite(scale)) acc.conversions.add(`${scale.toPrecision(12)} ${offset.toPrecision(12)}`);
  if (sample.unit !== undefined) acc.units.add(sample.unit);
  else acc.hasUnitless = true;
  if (sample.dimension !== undefined) acc.dimensions.add(sample.dimension);
}

export function evaluateAggregateAccumulator(
  acc: AggregateAccumulator,
  requirement: AggregateRequirement,
  opts: ValidationOpts,
): { passed: boolean; actual: string; failureReason?: FailureReasonCode } {
  const value = requirement.fn === 'count' ? acc.count
    : requirement.fn === 'sum' ? acc.sum
    : requirement.fn === 'min' ? (acc.count > 0 ? acc.min : 0)
    : requirement.fn === 'max' ? (acc.count > 0 ? acc.max : 0)
    : (acc.count > 0 ? acc.sum / acc.count : 0);
  const unitMismatch = acc.unreadableUnit
    || acc.units.size > 1
    || (acc.units.size > 0 && acc.hasUnitless)
    || acc.dimensions.size > 1
    || acc.conversions.size > 1;
  const invalid = acc.ambiguous || unitMismatch;
  const unitSuffix = acc.units.size === 1 && !acc.hasUnitless ? ` ${[...acc.units][0]}` : '';
  const passed = !invalid && numericOpMatches(requirement.op, value, requirement.value, opts);
  const actual = acc.ambiguous
    ? 'ambiguous multi-value subject'
    : acc.unreadableUnit
      ? 'unreadable unit'
      : unitMismatch
        ? `mixed units: ${[...acc.units, ...(acc.hasUnitless ? ['no unit'] : [])].join(', ')}`
        : `${value}${unitSuffix}`;
  return {
    passed,
    actual,
    failureReason: passed ? undefined : (invalid ? 'mismatch' : 'aggregate'),
  };
}

export function formatScalarWithUnit(value: string | number, unit: string | undefined): string {
  return unit ? `${value} ${unit}` : String(value);
}

export function formatAmbiguousValues(subject: SubjectValue): string {
  const items = subject.values.map((v, idx) => formatScalarWithUnit(v, subject.valueUnits?.[idx] ?? subject.unit));
  return `ambiguous (${items.length} values): ${items.join(', ')}`;
}

export function formatCompareSide(subject: SubjectValue): string {
  if (!subject.present) return '""';
  if (subject.values.length > 1) return formatAmbiguousValues(subject);
  return formatScalarWithUnit(subject.values[0], subject.valueUnits?.[0] ?? subject.unit);
}

export interface NumericCompareOutcome {
  passed: boolean;
  reason?: FailureReasonCode;
  actual: string;
}

/** Compare two single-valued numeric subjects, normalizing compatible units to SI
 *  when both sides carry units, preserving raw comparison when only one side
 *  carries a unit (e.g. an IFC attribute vs a quantity), and failing closed on
 *  ambiguous multi-matches, unreadable units, or incompatible dimensions. */
export function compareNumericSubjects(
  left: SubjectValue,
  right: SubjectValue,
  op: NumericOp,
  opts: ValidationOpts,
): NumericCompareOutcome {
  if (left.values.length > 1 || right.values.length > 1) {
    return {
      passed: false,
      reason: 'mismatch',
      actual: `${formatCompareSide(left)} ⟂ ${formatCompareSide(right)}`,
    };
  }

  const leftUnit = left.valueUnits?.[0] ?? left.unit;
  const rightUnit = right.valueUnits?.[0] ?? right.unit;
  const leftScale = left.valueSiScales?.[0];
  const rightScale = right.valueSiScales?.[0];
  const leftOffset = left.valueOffsetUnits?.[0];
  const rightOffset = right.valueOffsetUnits?.[0];
  const leftDim = left.valueDimensions?.[0];
  const rightDim = right.valueDimensions?.[0];

  const lv = Number(left.values[0]);
  const rv = Number(right.values[0]);
  const actual = `${formatScalarWithUnit(left.values[0], leftUnit)} ⟂ ${formatScalarWithUnit(right.values[0], rightUnit)}`;

  if (!Number.isFinite(lv) || !Number.isFinite(rv)) {
    return { passed: false, reason: 'notNumeric', actual };
  }
  if (Number.isNaN(leftScale) || Number.isNaN(rightScale)) {
    return { passed: false, reason: 'mismatch', actual };
  }
  if (leftDim !== undefined && rightDim !== undefined && leftDim !== rightDim) {
    return { passed: false, reason: 'mismatch', actual };
  }

  if (leftUnit !== undefined && rightUnit !== undefined) {
    if (leftUnit === rightUnit && leftScale === rightScale
      && leftOffset?.scale === rightOffset?.scale && leftOffset?.offset === rightOffset?.offset) {
      const passed = numericOpMatches(op, lv, rv, opts);
      return { passed, reason: passed ? undefined : 'mismatch', actual };
    }
    const leftSi = leftOffset ? offsetToSi(lv, leftOffset) : lv * (leftScale ?? NaN);
    const rightSi = rightOffset ? offsetToSi(rv, rightOffset) : rv * (rightScale ?? NaN);
    if (Number.isFinite(leftSi) && Number.isFinite(rightSi)) {
      const passed = numericOpMatches(op, leftSi, rightSi, opts);
      return { passed, reason: passed ? undefined : 'mismatch', actual };
    }
    return { passed: false, reason: 'mismatch', actual };
  }

  const passed = numericOpMatches(op, lv, rv, opts);
  return { passed, reason: passed ? undefined : 'mismatch', actual };
}
