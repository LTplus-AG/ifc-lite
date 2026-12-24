/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The value token of a quantity the export writes (#14817). `CountValue` is an
 * INTEGER in IFC4X3 and a NUMBER before it, so the schema of the finished file
 * decides: a count is `3` there and `3.` in an older file, which also keeps a
 * fraction. In IFC4X3 a fraction is rounded as a whole-number property is, and
 * listed (#14819). The Rust twin is `rust/export/src/step_log/counts.rs`.
 */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getWholeTypedSlots } from './attribute-real-slots.js';
import { changedValueMessage, isGivenValue, type ChangedValue } from './changed-integer-values.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { stepIntegerDigits, toStepReal } from './step-serialization.js';

const COUNT_VALUE_SLOT = 3;

/** Whether a count in a file of `schema` holds whole numbers only. */
export function countsAreWhole(schema: IfcSchemaVersion): boolean {
  return getWholeTypedSlots('IFCQUANTITYCOUNT', schema).has(COUNT_VALUE_SLOT);
}

/** The token for `quantity` in a file of `target`. */
export function quantityValueToken(quantity: Pick<Quantity, 'name' | 'type' | 'value'>, target: IfcSchemaVersion): string {
  if (quantity.type !== QuantityType.Count || !countsAreWhole(target)) return toStepReal(quantity.value);
  const digits = stepIntegerDigits(quantity.value);
  if (digits === null) throw new Error(`Cannot write quantity '${quantity.name}': ${target} holds a count as a whole number below 1e21, not ${quantity.value}`);
  return digits;
}

/** The change of one written count, or `null` when the file holds the value as given. */
export function changedCount(
  store: IfcDataStore, entityId: number, recordId: number, setName: string,
  quantity: Pick<Quantity, 'name' | 'type' | 'value'>, target: IfcSchemaVersion,
): ChangedValue | null {
  if (quantity.type !== QuantityType.Count || !countsAreWhole(target)) return null;
  const written = quantityValueToken(quantity, target);
  if (isGivenValue(quantity.value, written)) return null;
  const globalId = store.entities.getGlobalId(entityId);
  const where = `Quantity '${quantity.name}' in '${setName}' of #${entityId}${globalId ? ` (${globalId})` : ''}`;
  return { entityId, recordId, attribute: 'CountValue', written, message: changedValueMessage(where, quantity.value, written, 'quantity') };
}

/** A regenerated property's `NominalValue` token, with an `IfcCountMeasure` as whole digits where `target` wants them. */
export function wholeCountMeasure(token: string, target: IfcSchemaVersion): string {
  const value = /^IFCCOUNTMEASURE\(([^()]*)\)$/.exec(token)?.[1];
  if (value === undefined || !countsAreWhole(target)) return token;
  const digits = stepIntegerDigits(value);
  return digits === null ? '$' : `IFCCOUNTMEASURE(${digits})`;
}
