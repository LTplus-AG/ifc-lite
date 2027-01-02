/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The values a STEP export changes because the place they go to holds whole
 * numbers only (#14819). They are rounded (`Math.round`: halves go towards
 * positive infinity) or, for a property no whole number can be written for,
 * left out; the export goes through and lists each one. This file has the
 * comparison and the properties of regenerated sets; an edited attribute of a
 * record is `rounded-records.ts`.
 */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { warningDetail, type ExportWarningDetail } from './export-warning-details.js';
import type { RecordWarning } from './record-warnings.js';

/** One value the export did not write as given. */
export interface ChangedValue extends RecordWarning {
  /** The element or type that has the property; for a directly edited or created record, the record. */
  entityId: number;
  /** The record the value is in: the property, or the edited record itself. */
  recordId: number;
  /** The attribute of that record, such as `NominalValue`. */
  attribute: string;
  /** The whole number written, or `null` if the value was left out. */
  written: string | null;
}

/**
 * The number decimal text states, spelled one way: sign, digits without outer
 * zeros, exponent. `null` for any other text. Read from the text, as a double
 * cannot tell `1.00000000000000001` from 1.
 */
function decimalKey(text: string): string | null {
  const match = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction, exponent = '0'] = match;
  const digits = whole + fraction;
  if (digits === '') return null;
  let start = 0;
  while (digits[start] === '0') start++;
  if (start === digits.length) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return `${sign === '-' ? '-' : ''}${digits.slice(start, end)}e${Number(exponent) - fraction.length + digits.length - end}`;
}

/** Whether the whole number `digits` is the value that was given. */
export function isGivenValue(value: unknown, digits: string): boolean {
  if (typeof value === 'number') return Number(digits) === value;
  if (typeof value !== 'string' || value.trim() === '') return false;
  const given = decimalKey(value);
  if (given !== null) return given === decimalKey(digits);
  // Text such as `0x10` is a number to JavaScript only.
  return /^\s*0(?:x[\da-f]+|o[0-7]+|b[01]+)\s*$/i.test(value) && BigInt(value) === BigInt(digits);
}

/** A value left out because it is `NaN` or infinite, and not because it is no whole number. */
export const isNotFinite = (value: unknown): boolean => typeof value === 'number' && !Number.isFinite(value);

/** The value as given: text in quotes. */
export const givenText = (value: unknown): string => typeof value === 'string' ? JSON.stringify(value) : String(value);

/** `#id`, with the GlobalId if there is one. */
export function elementLabel(store: IfcDataStore, id: number): string {
  const globalId = store.entities.getGlobalId(id);
  return `#${id}${globalId ? ` (${globalId})` : ''}`;
}

/** Which warning the `message` of a change is (#14777). Kept beside the change, whose fields are `stats.changedValues`. */
const changeDetails = new WeakMap<ChangedValue, ExportWarningDetail>();

/** The change that `detail` describes. */
export function changedValue(change: Omit<ChangedValue, 'message'>, detail: ExportWarningDetail): ChangedValue {
  const named = { ...change, message: detail.message };
  changeDetails.set(named, detail);
  return named;
}

/** The entries of `stats.warningDetails` for `changes` of {@link changedValue}. */
export function changedValueDetails(changes: readonly ChangedValue[]): ExportWarningDetail[] {
  return changes.flatMap((change) => changeDetails.get(change) ?? []);
}

/**
 * The change of one written property, or `null` when the file holds the value
 * as given. `token` is the `NominalValue` the export wrote for it, so a type
 * that allows a fraction (`IFCCOUNTMEASURE(2.5)`) is never listed.
 */
export function changedIntegerProperty(
  store: IfcDataStore,
  entityId: number,
  recordId: number,
  setName: string,
  property: Pick<Property, 'name' | 'type' | 'value'>,
  token: string,
): ChangedValue | null {
  const value: unknown = property.value;
  // An IfcCountMeasure in IFC4X3 is whole too, whatever kind of number the property is (#14817). A number that is
  // not finite has no value in any property (#15029).
  const count = token.startsWith('IFCCOUNTMEASURE(') || (token === '$' && property.type === PropertyValueType.Real && typeof value === 'number');
  if ((property.type !== PropertyValueType.Integer && !count) || value === null || value === undefined) return null;
  const digits = /^\w+\(([+-]?\d+)\)$/.exec(token)?.[1];
  if (token !== '$' && (digits === undefined || isGivenValue(value, digits))) return null;

  const at = { name: property.name, set: setName, element: elementLabel(store, entityId), value: givenText(value) };
  return changedValue({ entityId, recordId, attribute: 'NominalValue', written: digits ?? null },
    digits !== undefined ? warningDetail('propertyRounded', { ...at, written: digits })
      : warningDetail(isNotFinite(value) ? 'propertyNotFinite' : 'propertyNotWhole', at));
}
