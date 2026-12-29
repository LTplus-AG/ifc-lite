/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityTable, PropertyTable } from '@ifc-lite/data';
import { userPropertyKey } from './user-key.js';

// User labels are a presentation convention. A STEP property set can literally
// be called "User X" or "IFC Properties", so the spelling alone is insufficient.
type Origins = Map<number, Set<string>>;
const sources = new WeakMap<PropertyTable | EntityTable, Origins>();

export function retainOrigins(properties: PropertyTable, origins: Origins): void {
  sources.set(properties, origins);
}

export function bindOrigins(entities: EntityTable, properties: PropertyTable): void {
  const origins = sources.get(properties);
  if (origins) sources.set(entities, origins);
}

export function sourceKey(
  table: PropertyTable | EntityTable,
  id: number,
  set: string,
  name: string,
): string | undefined {
  const origins = sources.get(table)?.get(id);
  // Name and Description already come from the effective entity row. Their
  // property-table projections still carry the old text after an edit.
  if (set === 'IFC Properties' && origins?.has('bsi::ifc::prop::' + name)) return undefined;
  return userPropertyKey(origins?.has(set) && set.startsWith('User ') ? set.slice(5) : set, name);
}
