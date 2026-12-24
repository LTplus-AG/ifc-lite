/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractPredefinedPropertySetNames, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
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

/** Parser rows as `PropertySet[]`, record ids kept. */
function asPropertySets(rows: ReturnType<typeof extractPropertiesOnDemand>): PropertySet[] {
  return rows.map(set => copySetIdentity(set, {
    name: set.name, globalId: set.globalId ?? '',
    properties: set.properties.map(property => copySetIdentity(property, { ...property, value: property.value as PropertyValue } as Property)),
    ...(set.predefined ? { predefined: true as const } : {}),
  }));
}

/**
 * The file's own property sets of `entityId`, for a view that has no reader for
 * them; undefined when the view reads its own (or is too old to say). Without
 * them an edited set would be written with the edited property alone. Passed to
 * `getForEntity` and never installed on the view, so the caller's view reads the
 * same after an export as before it, and each export reads its own store.
 */
export function storePropertyBase(store: IfcDataStore, view: MutablePropertyView, entityId: number): PropertySet[] | undefined {
  if (typeof view.hasPropertyBase !== 'function' || view.hasPropertyBase()) return undefined;
  const baseId = view.resolveBaseEntityId?.(entityId) ?? entityId;
  // A model without STEP bytes (server, table) has its properties in the table alone.
  if (!store.source?.length) return store.properties?.getForEntity(baseId) ?? [];
  return asPropertySets(extractPropertiesOnDemand(store, baseId, asMetadataReadView(view), entityId));
}

/**
 * Refuse two edits that a view without a reader accepted blindly (`base` is what
 * it could not see): the edit of a predefined set, which a view with a reader
 * refuses at once, and the rename of a set of the file, whose other members the
 * session did not rename.
 */
export function refuseBlindSetEdits(
  store: IfcDataStore, view: MutablePropertyView, entityId: number, names: ReadonlySet<string>, base: readonly PropertySet[],
): void {
  const current = asMetadataReadView(view);
  const ordinary = new Map(base.filter(set => !set.predefined).map(set => [set.name, set]));
  if (current) {
    const session = new Set(view.getForEntity(entityId, () => []).map(set => set.name));
    for (const name of extractPredefinedPropertySetNames(store, view.resolveBaseEntityId(entityId), current, entityId)) {
      if (!names.has(name) || ordinary.has(name) || !(session.has(name) || view.isPropertySetDeleted?.(entityId, name))) continue;
      throw new Error(`Cannot export the edit of "${name}" on #${entityId}: it is a predefined property set (its values are attributes of the IFC record), which is read-only.`);
    }
  }
  for (const { renamedPath } of view.getMutationsForEntity?.(entityId) ?? []) {
    if (!renamedPath || renamedPath.from.propName !== undefined) continue;
    const { psetName } = renamedPath.from;
    if (!ordinary.has(psetName) || view.isPropertySetDeleted?.(entityId, psetName) !== true) continue;
    throw new Error(`Cannot export the rename of "${psetName}" on #${entityId}: the session had no property reader, so the set's other properties were not renamed. Set one with setOnDemandExtractor before renaming.`);
  }
}

/** A new occurrence's saved definitions are reached through its new
 * relationships, rather than its id in the immutable source's metadata map.
 * Read those definitions with the canonical parser before applying its overlay;
 * name-only virtual sets must not erase distinct saved instances (#9296). */
export function overlayPropertyBase(
  ctx: PropertySetContext, entityId: number,
  relationships: readonly { psetId: number }[] | undefined,
): { properties: PropertySet[]; quantities: QuantitySet[] } | undefined {
  // @raw-entity-enumeration-ok immutable source membership only; these definitions are parsed below before the current overlay is applied.
  const ids = [...new Set(relationships?.map(rel => rel.psetId))]
    .filter(id => ctx.dataStore.entityIndex.byId.has(id));
  if (!ids.length) return undefined;
  const source = { ...ctx.dataStore,
    onDemandPropertyMap: new Map([[entityId, ids]]),
    onDemandQuantityMap: new Map([[entityId, ids]]),
  };
  const view = asMetadataReadView(ctx.mutationView);
  return {
    properties: asPropertySets(extractPropertiesOnDemand(source, entityId, view)),
    quantities: extractQuantitiesOnDemand(source, entityId).map(set => copySetIdentity(set, {
      // Saved identities belong to the source, not a derived set of this new owner.
      name: set.name, globalId: '', quantities: set.quantities,
    })),
  };
}
