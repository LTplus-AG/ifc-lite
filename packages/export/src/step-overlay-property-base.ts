/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, extractPredefinedPropertySetNames, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { Property, PropertySet, PropertyValue, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertySetContext } from './step-property-set-readers.js';

/** Parser record ids, and the records that attach a set, are intentionally non-enumerable and lost on spread. */
export function setRecordId(source: object): number | undefined {
  return 'expressId' in source && typeof source.expressId === 'number' ? source.expressId : undefined;
}

export function copySetIdentity<T extends object>(source: object, copy: T): T {
  const id = setRecordId(source);
  if (id !== undefined) Object.defineProperty(copy, 'expressId', { value: id });
  if ('attachedBy' in source) Object.defineProperty(copy, 'attachedBy', { value: source.attachedBy });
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
 * Minimal duck-typed stores (`{ source, entityIndex }`, no `getEntity`) still
 * carry STEP bytes and an index; give `effectiveMetadataRecord` a reader over
 * those bytes while leaving real parsed stores untouched so their memo caches
 * and entity-accessor identity stay intact.
 */
function withEntityReader(store: IfcDataStore): IfcDataStore {
  if (typeof store.getEntity === 'function' || !store.source?.length) return store;
  const extractor = new EntityExtractor(store.source);
  return {
    ...store,
    getEntity(id: number) {
      // @raw-entity-enumeration-ok immutable source point read for minimal stores without getEntity; effectiveMetadataRecord applies live edits above it.
      const ref = store.entityIndex?.byId?.get(id);
      return ref ? extractor.extractEntity(ref) : null;
    },
  };
}

export function readStorePropertyBase(store: IfcDataStore, view: MutablePropertyView, entityId: number): PropertySet[] {
  const baseId = view.resolveBaseEntityId?.(entityId) ?? entityId;
  // A model without STEP bytes (server, table) has its properties in the table alone.
  if (!store.source?.length) return store.properties?.getForEntity(baseId) ?? [];
  const current = asMetadataReadView(view);
  if (!current && !store.onDemandPropertyMap) return store.properties?.getForEntity(baseId) ?? [];
  return asPropertySets(extractPropertiesOnDemand(withEntityReader(store), baseId, current, entityId));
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
  return readStorePropertyBase(store, view, entityId);
}

/** Refuse the edits that a view without a reader accepted and that `base`, which it could not see, shows to be wrong.
 * When `base` is undefined (a reader is attached now), checks lazily so edits made before the reader connected are still caught. */
export function refuseBlindSetEdits(store: IfcDataStore, view: MutablePropertyView, entityId: number, base?: readonly PropertySet[] | (() => readonly PropertySet[])): void {
  if (typeof view.refuseBlindEdits !== 'function') return;
  const current = asMetadataReadView(view);
  // Also names the predefined sets whose values the parser cannot read.
  const predefined = () => current && store.source?.length
    ? extractPredefinedPropertySetNames(withEntityReader(store), view.resolveBaseEntityId(entityId), current, entityId) : [];
  view.refuseBlindEdits(entityId, base ?? (() => readStorePropertyBase(store, view, entityId)), predefined);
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
  const source = { ...withEntityReader(ctx.dataStore),
    onDemandPropertyMap: new Map([[entityId, ids]]),
    onDemandQuantityMap: new Map([[entityId, ids]]),
  };
  const view = asMetadataReadView(ctx.mutationView);
  return {
    properties: asPropertySets(extractPropertiesOnDemand(source, entityId, view)),
    quantities: extractQuantitiesOnDemand(source, entityId, view).map(set => copySetIdentity(set, {
      // Saved identities belong to the source, not a derived set of this new owner.
      name: set.name, globalId: '', quantities: set.quantities,
    })),
  };
}
