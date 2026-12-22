/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, PropertyValue } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { singleValueIntegerDigits, type IfcDataStore } from '@ifc-lite/parser';
import { asMetadataReadView } from './step-overlay-property-base.js';

/**
 * A property's value with every digit the file states. The readers give an
 * INTEGER as a double, which rounds it beyond 2^53, so a writer takes the
 * digits from the property's record, as text (#14585). Only a member this
 * session left alone still names that record; a renamed one names it through
 * its origin. The caller's own number is never replaced by the file's.
 */
export function unroundedPropertyValue(
  store: IfcDataStore, view: MutablePropertyView | null | undefined, entityId: number, setName: string,
  property: { name: string; value: unknown },
): PropertyValue {
  const value = property.value as PropertyValue;
  if (typeof value !== 'number' || Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
  const origin = view?.getPropertyMutation?.(entityId, setName, property.name)?.renamedFrom;
  const id = origin && !origin.edited ? origin.sourceId : (property as Property & { expressId?: number }).expressId;
  const digits = id === undefined ? null : singleValueIntegerDigits(store, id, asMetadataReadView(view));
  return digits !== null && Number(digits) === value ? digits : value;
}
