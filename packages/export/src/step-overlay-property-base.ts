/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractPropertiesOnDemand, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import type { Property, PropertySet, PropertyValue, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySetContext } from './step-property-set-readers.js';

/** Parser record ids are intentionally non-enumerable and lost on spread. */
export function copySetIdentity<T extends object>(source: object, copy: T): T {
  if ('expressId' in source && typeof source.expressId === 'number') {
    Object.defineProperty(copy, 'expressId', { value: source.expressId });
  }
  return copy;
}

/** Duck-typed metadata adapter for callers passing partial `MutablePropertyView` mocks. */
export function asMetadataReadView(view: MutablePropertyView | null | undefined): Parameters<typeof extractPropertiesOnDemand>[2] {
  if (!view) return undefined;
  return typeof view.getNewEntity === 'function'
    && typeof view.getNewEntities === 'function'
    && typeof view.getPositionalMutationsForEntity === 'function'
    && typeof view.getAttributeMutationsForEntity === 'function'
    && typeof view.getMutationRevision === 'function'
    && typeof view.isDeleted === 'function'
    && typeof view.getEntityTypeMutation === 'function'
    && typeof view.getTypeMutations === 'function'
    ? view
    : undefined;
}

/** A new occurrence's saved definitions are reached through its new
 * relationships, rather than its id in the immutable source's metadata map.
 * Read those definitions with the canonical parser before applying its overlay;
 * name-only virtual sets must not erase distinct saved instances (#9296). */
export function overlayPropertyBase(
  ctx: PropertySetContext, entityId: number,
  relationships: readonly { psetId: number }[] | undefined,
): { properties: PropertySet[]; quantities: QuantitySet[] } | undefined {
  // @raw-entity-enumeration-ok immutable source membership and authored property sets; these definitions are parsed below before the current overlay is applied.
  const ids = [...new Set(relationships?.map(rel => rel.psetId))]
    .filter(id => ctx.dataStore.entityIndex.byId.has(id) || Boolean(ctx.mutationView?.getNewEntity?.(id)));
  if (!ids.length) return undefined;
  const source = { ...ctx.dataStore,
    onDemandPropertyMap: new Map([[entityId, ids]]),
    onDemandQuantityMap: new Map([[entityId, ids]]),
  };
  const view = asMetadataReadView(ctx.mutationView);
  return {
    properties: extractPropertiesOnDemand(source, entityId, view).map(set => copySetIdentity(set, {
      name: set.name, globalId: set.globalId ?? '',
      properties: set.properties.map(property => {
        const copy: Property = { ...property, value: property.value as PropertyValue };
        const expressId = (property as Property & { expressId?: number }).expressId;
        if (expressId !== undefined) Object.defineProperty(copy, 'expressId', { value: expressId });
        return copy;
      }),
      ...(set.predefined ? { predefined: true as const } : {}),
    })),
    quantities: extractQuantitiesOnDemand(source, entityId, view).map(set => copySetIdentity(set, {
      // Saved identities belong to the source, not a derived set of this new owner.
      name: set.name, globalId: '', quantities: set.quantities,
    })),
  };
}
