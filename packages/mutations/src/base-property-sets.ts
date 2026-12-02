/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, PropertyValueType } from '@ifc-lite/data';
import type { PropertyValue } from './types.js';
import type { PropertyExtractor } from './mutable-property-view.js';

/** An on-demand extractor's answer as `PropertySet[]` (`globalId` defaults to an empty string). */
export function normalizeExtractedSets(sets: ReturnType<PropertyExtractor>): PropertySet[] {
  return sets.map(pset => ({
    name: pset.name,
    globalId: pset.globalId || '',
    properties: pset.properties.map(prop => ({
      name: prop.name,
      type: prop.type as PropertyValueType,
      value: prop.value as PropertyValue,
      ...(prop.values ? { values: [...prop.values] } : {}),
      // Rules read a list / table member by member (#5475); a base
      // property seen through the overlay must keep saying it is one.
      ...(prop.structure ? { structure: prop.structure } : {}),
      ...(prop.unit ? { unit: prop.unit } : {}),
      ...(prop.unitSiScale !== undefined ? { unitSiScale: prop.unitSiScale } : {}),
      ...(prop.unitSiOffset !== undefined ? { unitSiOffset: prop.unitSiOffset } : {}),
      dataType: prop.dataType,
    })),
    // A predefined set (door lining ...) is read-only; the view refuses edits to it.
    ...(pset.predefined ? { predefined: true as const } : {}),
  }));
}
