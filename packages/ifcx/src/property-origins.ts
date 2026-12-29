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

// Reserve literal names first. If a new "X" would absorb "User X", keep
// the latter's display spelling, and propagate through "User User X" etc.
// This keeps whole sets distinct regardless of iteration order (#15859).
export function reservedNames(
  table: PropertyTable | EntityTable,
  id: number,
  sets: readonly { name: string }[],
): Set<string> | undefined {
  const origins = sources.get(table)?.get(id);
  if (!origins || sets.length < 2) return undefined;
  const names = new Set(sets.map(set => set.name));
  const reserved = new Set<string>();
  for (const name of names) {
    if (!name.startsWith('User ') || !origins.has(name)) reserved.add(name);
  }
  // Set iteration includes additions. Only existing, longer names can join.
  for (const name of reserved) {
    const next = 'User ' + name;
    if (names.has(next)) reserved.add(next);
  }
  return reserved;
}

export function sourceKey(
  table: PropertyTable | EntityTable,
  id: number,
  set: string,
  name: string,
  reserved: Set<string> | undefined,
): string | undefined {
  const origins = sources.get(table)?.get(id);
  // Name and Description already come from the effective entity row. Their
  // property-table projections still carry the old text after an edit.
  if (set === 'IFC Properties' && origins?.has('bsi::ifc::prop::' + name)) return undefined;
  return userPropertyKey(origins?.has(set) && !reserved?.has(set) && set.startsWith('User ') ? set.slice(5) : set, name);
}
