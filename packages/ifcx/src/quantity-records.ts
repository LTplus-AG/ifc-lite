/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import { isTypedPropertyValue } from './types.js';

/**
 * The IFC type of a quantity in a `TypedPropertyValue` (#14955). A record
 * with one of these is a quantity in any set, and never a property.
 */
export const QUANTITY_TYPE_NAMES: Record<QuantityType, string> = {
  [QuantityType.Length]: 'IfcQuantityLength',
  [QuantityType.Area]: 'IfcQuantityArea',
  [QuantityType.Volume]: 'IfcQuantityVolume',
  [QuantityType.Count]: 'IfcQuantityCount',
  [QuantityType.Weight]: 'IfcQuantityWeight',
  [QuantityType.Time]: 'IfcQuantityTime',
  [QuantityType.Number]: 'IfcQuantityNumber',
};
const QUANTITY_TYPES = new Map(Object.entries(QUANTITY_TYPE_NAMES).map(([type, name]) => [name, Number(type) as QuantityType]));

/** The type of a quantity record; `undefined` for every other value. */
export const quantityTypeOf = (value: unknown): QuantityType | undefined =>
  isTypedPropertyValue(value) && typeof value.value === 'number' ? QUANTITY_TYPES.get(value.type) : undefined;

const QUANTITY_NAME = /(?:Volume|Area|Length|Weight|Mass|Count|Perimeter)$|^(?:Width|Height|Depth|Thickness)$/;

/** Whether a flat key with this last segment holds a quantity: a common quantity name, or a compound one such as `GrossArea`. */
export function isQuantityProperty(propName: string): boolean {
  return QUANTITY_NAME.test(propName);
}
