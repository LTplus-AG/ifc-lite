/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The value token of a quantity the export writes (#14817). `CountValue` is an
 * INTEGER in IFC4X3 and a NUMBER before it, so the schema of the finished file
 * decides (in a merge the merged file's, `countSchema`): a count is `3` there and `3.` in an older file, which also keeps a
 * fraction. In IFC4X3 a fraction is rounded as a whole-number property is, and
 * listed (#14819). The Rust twin is `rust/export/src/step_log/counts.rs`.
 */

import type { Quantity } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getWholeTypedSlots } from './attribute-real-slots.js';
import { changedValue, elementLabel, givenText, isGivenValue, type ChangedValue } from './changed-integer-values.js';
import { warningDetail } from './export-warning-details.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { quantityTypeToIfcType, stepIntegerDigits, toStepReal } from './step-serialization.js';

const COUNT_VALUE_SLOT = 3;
const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** Whether a count in a file of `schema` holds whole numbers only. */
export function countsAreWhole(schema: IfcSchemaVersion): boolean {
  return getWholeTypedSlots('IFCQUANTITYCOUNT', schema).has(COUNT_VALUE_SLOT);
}

/** Whether `quantity` is written as a count that `target` holds as a whole number. */
function isWholeCount(quantity: Pick<Quantity, 'type'>, target: IfcSchemaVersion): boolean {
  return quantityTypeToIfcType(quantity.type) === 'IFCQUANTITYCOUNT' && countsAreWhole(target);
}

/** The token for `quantity` in a file of `target`. */
export function quantityValueToken(quantity: Pick<Quantity, 'name' | 'type' | 'value'>, target: IfcSchemaVersion): string {
  if (Reflect.get(quantity, MISSING_MEASUREMENT_SYMBOL) === true) return '$';
  if (!isWholeCount(quantity, target)) return toStepReal(quantity.value);
  const digits = stepIntegerDigits(quantity.value);
  if (digits === null) throw new Error(`Cannot write quantity '${quantity.name}': ${target} holds a count as a whole number below 1e21, not ${quantity.value}`);
  return digits;
}

/** The change of one written count, or `null` when the file holds the value as given. */
export function changedCount(
  store: IfcDataStore, entityId: number, recordId: number, setName: string,
  quantity: Pick<Quantity, 'name' | 'type' | 'value'>, target: IfcSchemaVersion,
): ChangedValue | null {
  if (Reflect.get(quantity, MISSING_MEASUREMENT_SYMBOL) === true) return null;
  if (!isWholeCount(quantity, target)) return null;
  const written = quantityValueToken(quantity, target);
  if (isGivenValue(quantity.value, written)) return null;
  return changedValue({ entityId, recordId, attribute: 'CountValue', written },
    warningDetail('quantityRounded', { name: quantity.name, set: setName, element: elementLabel(store, entityId), value: givenText(quantity.value), written }));
}

/** A regenerated property's `NominalValue` token, with an `IfcCountMeasure` as whole digits where `target` wants them. */
export function wholeCountMeasure(token: string, target: IfcSchemaVersion): string {
  const value = /^IFCCOUNTMEASURE\(([^()]*)\)$/.exec(token)?.[1];
  if (value === undefined || !countsAreWhole(target)) return token;
  const digits = stepIntegerDigits(value);
  return digits === null ? '$' : `IFCCOUNTMEASURE(${digits})`;
}
