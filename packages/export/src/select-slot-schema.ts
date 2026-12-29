/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import type { SchemaRegistry } from '@ifc-lite/parser';

export function isSelectType(type: string, registry: SchemaRegistry): boolean {
  return Object.prototype.hasOwnProperty.call(registry.selects, type);
}

// Memoized, per registry, `ENTITY` → Map<slotIndex, selectName> for scalar
// (non-aggregate) slots whose declared type is a SELECT.
const selectSlotCache = new WeakMap<SchemaRegistry, Map<string, Map<number, string>>>();

export function getSelectSlots(entityType: string, registry: SchemaRegistry): Map<number, string> {
  let cache = selectSlotCache.get(registry);
  if (!cache) selectSlotCache.set(registry, (cache = new Map()));
  const key = entityType.toUpperCase();
  const cached = cache.get(key);
  if (cached) return cached;
  const slots = new Map<number, string>();
  const canonical = IFC_ENTITY_NAMES[key] ?? entityType;
  const entity = Object.prototype.hasOwnProperty.call(registry.entities, canonical)
    ? registry.entities[canonical]
    : undefined;
  const attrs = entity?.allAttributes ?? entity?.attributes ?? [];
  attrs.forEach((attr, i) => {
    // Only scalar SELECT slots — an aggregate of a select carries a list value
    // and is left to the default serializer.
    if (!attr.isArray && !attr.isList && !attr.isSet && isSelectType(attr.type, registry)) {
      slots.set(i, attr.type);
    }
  });
  cache.set(key, slots);
  return slots;
}

export function isOptionalSlot(entityType: string, index: number, registry: SchemaRegistry): boolean {
  const entity = registry.entities[IFC_ENTITY_NAMES[entityType.toUpperCase()] ?? entityType];
  return (entity?.allAttributes ?? entity?.attributes)?.[index]?.optional === true;
}
