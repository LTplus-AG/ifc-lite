/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How one source value becomes the properties a person reads in the panel. */

import { PropertyValueType, type PropertyTableBuilder } from '@ifc-lite/data';
import type { JsonValue } from '@ifc-lite/site-context';

/** The source's own outline, as the footprint preview keeps it; not something to read, and the layer's file still holds it. */
export const RAW_GEOMETRY = new Set(['source_wkb_hex', 'source_coordinates']);

/** One source value as the properties a person reads: objects by their members, a list as text, an empty list not at all. */
function readableProperties(name: string, value: JsonValue): { name: string; type: PropertyValueType; value: string | number | boolean }[] {
  if (value === null) return [];
  if (typeof value === 'number') return [{ name, type: PropertyValueType.Real, value }];
  if (typeof value === 'boolean') return [{ name, type: PropertyValueType.Boolean, value }];
  if (typeof value === 'string') return [{ name, type: PropertyValueType.Label, value }];
  if (!Array.isArray(value)) return Object.entries(value).flatMap(([key, inner]) => (RAW_GEOMETRY.has(key) ? [] : readableProperties(`${name}.${key}`, inner)));
  if (value.length === 0) return [];
  if (value.every((item) => typeof item === 'object' && !Array.isArray(item))) return value.flatMap((item, index) => readableProperties(`${name}.${index + 1}`, item));
  return [{ name, type: PropertyValueType.Text, value: value.some((item) => typeof item === 'object') ? JSON.stringify(value) : value.join(', ') }];
}

export type PropertySink = (expressId: number, pset: string, name: string, value: JsonValue) => void;

/**
 * Adds readable properties to `properties`, one entity after the other.
 *
 * A source may name one member `a.b` and also hold `b` within `a`. A lookup by name finds only the first of
 * two equal names, so the second gets a number.
 */
export function propertySink(properties: PropertyTableBuilder): PropertySink {
  let named = { entityId: 0, names: new Set<string>() };
  return (entityId, psetName, propName, raw) => {
    if (named.entityId !== entityId) named = { entityId, names: new Set() };
    for (const { name, type, value } of readableProperties(propName, raw)) {
      let free = name;
      for (let n = 2; named.names.has(`${psetName}\0${free}`); n++) free = `${name} (${n})`;
      named.names.add(`${psetName}\0${free}`);
      properties.add({ entityId, psetName, psetGlobalId: '', propName: free, propType: type, value });
    }
  };
}
