/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared headless reads fold live edits once for SDK, CLI and MCP hosts. */

import type {
  EntityRef,
  EntityData,
  EntityAttributeData,
  PropertySetData,
  QuantitySetData,
  ClassificationData,
  MaterialData,
  DocumentData,
  EntityRelationshipsData,
  QueryBackendMethods,
  QueryDescriptor,
} from '../index.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import {
  extractAllEntityAttributes,
  extractClassificationsOnDemand,
  extractDocumentsOnDemand,
  extractMaterialsOnDemand,
  extractRelationshipsOnDemand,
  extractExactRelatedIds,
  expandTypes,
  QUERY_REL_TYPE_MAP,
  isQueryableObjectType,
} from '@ifc-lite/parser';
import { attributeNamesForSchema } from './schema-tables.js';
import { EntityNode } from '@ifc-lite/query';
import type { MutablePropertyView } from '@ifc-lite/mutations';

import type { CreatedEntity, PendingOverlay } from './overlay.js';
import { authoredValue } from './authored-attribute-value.js';
import { foldRelationshipRows } from './backend-query-relationships.js';
import { createTypePropertiesReader } from './backend-query-type-properties.js';
import { iterateQueryCandidates, validatePagination } from './backend-query-fast.js';
import { filterQueryCandidates } from './backend-query-filter.js';
import { resolveHeadlessDecomposeOverlay, walkDecomposes, walkRelatedParts } from './backend-query-decompose.js';
import { createEntityUnitsResolver, createStoreQuantityMapper } from './quantity-unit-mapper.js';
// `expandTypes` used to be defined here; it now comes from `@ifc-lite/parser`,
// shared with the other query backends (see `query-backend-maps.ts`). Re-exported
// so this module's consumers are unaffected by where it lives.
export { expandTypes };

/** Shared predicate for unfiltered headless object queries. */
export const isProductType = isQueryableObjectType;

function createdEntityData(created: CreatedEntity, ref: EntityRef, store: IfcDataStore): EntityData {
  const names = attributeNamesForSchema(created.ifcType, store.schemaVersion);
  const objectType = authoredValue(created.attributes[names.indexOf('ObjectType')]);
  return {
    ref,
    globalId: created.globalId,
    name: created.name ?? '',
    type: created.ifcType,
    description: created.description ?? '',
    objectType: typeof objectType === 'string' ? objectType : '',
  };
}

/**
 * Build the query adapter over a store, folding whatever `overlay()` returns at
 * call time. `overlay` is a getter, not a value: the backend creates its
 * `MutablePropertyView` lazily on the first mutation, so a session that is only
 * ever read gets `null` on every call and keeps the original store-only path.
 */
export function createQueryAdapter(
  store: IfcDataStore,
  modelId: string,
  overlay: () => PendingOverlay | null,
  mutationView: () => MutablePropertyView | null,
  options: {
    paginationError?: new (message: string) => Error;
    normalizeTypePropertyValue?: (value: unknown) => string | number | boolean | null;
  } = {},
): QueryBackendMethods {
  const PaginationError = options.paginationError ?? Error;
  const normalizeTypePropertyValue = options.normalizeTypePropertyValue ??
    ((value: unknown) => value as string | number | boolean | null);
  /** The mutation view, only once it holds edits: an untouched session reads the store as parsed. */
  function liveView(): MutablePropertyView | undefined {
    const view = mutationView();
    return view?.hasPendingChanges() ? view : undefined;
  }

  function entityData(ref: EntityRef): EntityData | null {
    const pending = overlay();
    // With a view a point lookup: `pending.deleted` copies every tombstone, once per entity read.
    const view = liveView();
    if (view ? view.isDeleted(ref.expressId) : pending?.deleted.has(ref.expressId)) return null;
    const created = pending?.createdEntity(ref.expressId);
    if (created) {
      const data = createdEntityData(created, ref, store);
      return { ...data, type: pending?.effectiveType(ref.expressId) ?? data.type };
    }
    // @raw-entity-enumeration-ok tombstones and overlay-created ids returned above; this point probe only checks the remaining parsed source
    if (!store.entityIndex.byId.has(ref.expressId)) return null;
    const node = new EntityNode(store, ref.expressId);
    const type = node.type;
    if (!type || type === 'Unknown') return null;
    return withOverrides({
      ref,
      globalId: node.globalId,
      name: node.name,
      type: pending?.effectiveType(ref.expressId) ?? type,
      description: node.description,
      objectType: node.objectType,
    }, pending, ref.expressId);
  }

  function withOverrides(data: EntityData, pending: PendingOverlay | null, expressId: number): EntityData {
    if (!pending) return data;
    const overrides = pending.attributes(expressId);
    const positional = pending.positionalAttributes(expressId);
    if (overrides.size === 0 && positional.size === 0 && !pending.effectiveType(expressId)) return data;
    // Positional slots are named by the effective class (a queued retype wins).
    const effectiveType = pending.effectiveType(expressId);
    const exactType = effectiveType ?? (store.entities.getTypeName(expressId) || data.type);
    const names = attributeNamesForSchema(exactType, store.schemaVersion);
    const hasGlobalIdSlot = names.length === 0 || names.includes('GlobalId');
    let nextGlobalId = hasGlobalIdSlot ? data.globalId : '';
    const namedGlobalId = overrides.get('GlobalId');
    if (hasGlobalIdSlot && namedGlobalId !== undefined) {
      const authored = authoredValue(namedGlobalId);
      const isUnset = ['', '$', '*'].includes(namedGlobalId.trim());
      if (typeof authored === 'string') nextGlobalId = authored;
      else if (isUnset) nextGlobalId = '';
    }
    const next = {
      ...data,
      globalId: nextGlobalId,
      type: effectiveType ?? data.type,
      name: overrides.get('Name') ?? data.name,
      description: overrides.get('Description') ?? data.description,
      objectType: overrides.get('ObjectType') ?? data.objectType,
    };
    if (effectiveType && names.length > 0 && !names.includes('ObjectType')) next.objectType = '';
    for (const [index, value] of positional) {
      const authored = authoredValue(value);
      const isUnset = value == null || (typeof value === 'string' && ['', '$', '*'].includes(value.trim()));
      const text = typeof authored === 'string' ? authored : isUnset ? '' : null;
      if (text === null) continue;
      if (names[index] === 'GlobalId') next.globalId = text;
      else if (names[index] === 'Name') next.name = text;
      else if (names[index] === 'Description') next.description = text;
      else if (names[index] === 'ObjectType') next.objectType = text;
    }
    return next;
  }
  function properties(ref: EntityRef, captured?: PendingOverlay | null): PropertySetData[] {
    // `captured` lets a caller that already has the overlay pass it in rather
    // than have it rebuilt per entity — the filter loop in `entities()` runs
    // this once per candidate row.
    const pending = captured !== undefined ? captured : overlay();
    // An entity this session deleted answers nothing, as `entityData` and
    // `entities` already have it answer nothing (#2014 review).
    if (pending?.deleted.has(ref.expressId)) return [];
    // `getForEntity` reads the same on-demand extraction the store would, then
    // applies the overlay on top — so it is the whole answer, not the delta.
    const psets = pending
      ? pending.propertySets(ref.expressId)
      : new EntityNode(store, ref.expressId).properties();
    return psets.map((pset) => ({
      name: pset.name,
      globalId: pset.globalId,
      properties: pset.properties.map((p) => ({ name: p.name, type: p.type, value: p.value as string | number | boolean | null })),
    }));
  }

  function quantities(ref: EntityRef): QuantitySetData[] {
    const pending = overlay();
    if (pending?.deleted.has(ref.expressId)) return [];
    const mapQuantity = createStoreQuantityMapper(store, pending ? liveView() : null);
    const qsets = pending
      ? pending.quantitySets(ref.expressId)
      : new EntityNode(store, ref.expressId).quantities();
    return qsets.map((qset) => ({
      name: qset.name,
      quantities: qset.quantities.map((q) => mapQuantity(q, ref.expressId, qset.name)),
    }));
  }

  function attributes(ref: EntityRef): EntityAttributeData[] {
    const pending = overlay();
    if (pending?.deleted.has(ref.expressId)) return [];
    const created = pending?.createdEntity(ref.expressId);
    const base = created
      // Not in the store, so there is nothing to extract: name the authored
      // positional list from the schema instead. Cross-schema, because a created
      // IFC2X3 or IFC4X3 class is not in the IFC4 codegen pin (#2003).
      ? namedAuthoredAttributes(created)
      : extractAllEntityAttributes(store, ref.expressId);
    if (!pending) return base;
    const overrides = pending.attributes(ref.expressId);
    const positional = pending.positionalAttributes(ref.expressId);
    if (overrides.size === 0 && positional.size === 0) return base;
    // Overwrite what the base carries, then append what it does not. The append
    // is the half that was missing (#2014): `extractAllEntityAttributes` omits
    // an attribute whose stored value is `$`, so setting a previously-unset
    // `Description` changed the top-level field while this list still denied it
    // — one payload contradicting itself. Appended names go last; the list is
    // name-keyed and its order is not positional (the base already drops nulls).
    const merged = new Map(base.map((attribute) => [attribute.name, attribute.value]));
    const writes = new Map<string, unknown>(overrides);
    const exactType = created?.ifcType ?? store.entities.getTypeName(ref.expressId);
    const names = attributeNamesForSchema(exactType, store.schemaVersion);
    for (const [index, value] of positional) {
      const name = names[index];
      if (name) writes.set(name, value);
    }
    for (const [name, value] of writes) {
      const authored = authoredValue(value);
      if (authored === undefined) merged.delete(name);
      else merged.set(name, authored);
    }
    return [...merged].map(([name, value]) => ({ name, value }));
  }

  function namedAuthoredAttributes(created: CreatedEntity): EntityAttributeData[] {
    // The *model's* schema, not the IFC4 pin. `IfcRelCoversSpaces` names slot 4
    // `RelatedSpace` in IFC2X3 and `RelatingSpace` in IFC4, so the pinned answer
    // reported a name the file would not serialise. Falls back to the parser's
    // cross-schema list when the declared schema does not carry the class.
    const names = attributeNamesForSchema(created.ifcType, store.schemaVersion);
    const out: EntityAttributeData[] = [];
    for (let i = 0; i < created.attributes.length; i++) {
      const value = authoredValue(created.attributes[i]);
      if (value === undefined) continue;
      // No synthetic `Attribute7` names: `bim.attributes` is a list of IFC
      // EXPRESS attribute names, and an invented one is not one. A payload
      // longer than the schema knows about is the caller's to explain.
      const name = names[i];
      if (name === undefined) continue;
      out.push({ name, value });
    }
    return out;
  }

  const readTypeProperties = createTypePropertiesReader(store, liveView, normalizeTypePropertyValue);

  const adapter: QueryBackendMethods = {
    entities(descriptor: QueryDescriptor): EntityData[] {
      const pending = overlay();
      const requested = descriptor.types && descriptor.types.length > 0
        ? expandTypes(descriptor.types, store.schemaVersion)
        : null;
      const hasFilters = Boolean(descriptor.filters && descriptor.filters.length > 0);
      const materialize = (expressId: number, overlayCreated: boolean): EntityData => {
        const ref = { modelId, expressId };
        if (overlayCreated) {
          const created = pending?.createdEntity(expressId);
          if (!created) throw new Error(`Missing pending entity #${expressId} during enumeration`);
          return withOverrides(createdEntityData(created, ref, store), pending, expressId);
        }
        const node = new EntityNode(store, expressId);
        return withOverrides({
          ref,
          globalId: node.globalId,
          name: node.name,
          type: node.type,
          description: node.description,
          objectType: node.objectType,
        }, pending, expressId);
      };

      if (!hasFilters) {
        const window = validatePagination(descriptor, PaginationError);
        if (window.maxLimit === 0) return [];
        const results: EntityData[] = [];
        let seen = 0;
        for (const { expressId, overlayCreated } of iterateQueryCandidates(store, mutationView(), requested)) {
          if (seen < window.skipOffset) { seen++; continue; }
          if (results.length >= window.maxLimit) break;
          seen++;
          results.push(materialize(expressId, overlayCreated));
        }
        return results;
      }

      const candidates = Array.from(iterateQueryCandidates(store, mutationView(), requested));
      let surviving = filterQueryCandidates(candidates, descriptor.filters!, {
        store,
        modelId,
        pending,
        properties,
        quantities,
        readTypeProperties,
      });
      // An explicit zero limit is empty. Reject invalid bounds rather than
      // quietly serving more rows than the caller requested (#2298).
      const filteredWindow = validatePagination(descriptor, PaginationError);
      if (filteredWindow.skipOffset > 0) surviving = surviving.slice(filteredWindow.skipOffset);
      if (filteredWindow.maxLimit !== Infinity) surviving = surviving.slice(0, filteredWindow.maxLimit);
      return surviving.map(({ expressId, overlayCreated }) => materialize(expressId, overlayCreated));
    },
    // Headless contexts have no interactive viewer filter, so there is never an
    // "active filter" to report (issue #1107).
    entitiesMatchingActiveFilter: () => null,
    entityData,
    attributes,
    properties: (ref: EntityRef) => properties(ref),
    quantities,
    entityUnits(ref: EntityRef) {
      const pending = overlay();
      if (pending?.deleted.has(ref.expressId)) return null;
      return createEntityUnitsResolver(store, liveView())(ref.expressId);
    },
    // Relationship-derived reads resolve through the live mutation view, so what
    // this session authored reads back before export (#9296); read-only keeps the store path.
    classifications(ref: EntityRef): ClassificationData[] {
      return extractClassificationsOnDemand(store, ref.expressId, liveView());
    },
    materials(ref: EntityRef): MaterialData | null {
      return extractMaterialsOnDemand(store, ref.expressId, liveView());
    },
    typeProperties: readTypeProperties,
    documents(ref: EntityRef): DocumentData[] {
      return extractDocumentsOnDemand(store, ref.expressId, liveView());
    },
    relationships(ref: EntityRef): EntityRelationshipsData {
      const result = extractRelationshipsOnDemand(store, ref.expressId);
      const pending = overlay();
      if (!pending) return result;
      return foldRelationshipRows(result, pending, ref, entityData);
    },
    /**
     * Containment, aggregation and typing, with the session's queued edits
     * applied (#2014).
     *
     * This is the seam every containment answer already passes through:
     * `bim.storey`, `bim.path`, `bim.contains`, `bim.decomposes` and
     * `bim.containedIn` are all thin wrappers over it. Folding here is what
     * stopped `query_entities(in_storey)` from dropping an entity that the same
     * session had just created *and* placed with a queued
     * `IfcRelContainedInSpatialStructure` — a query that returns an entity
     * without the filter and drops it with one reads as a wrong storey rather
     * than a missing fold.
     *
     * Three rules, in order:
     *
     * 1. A parsed edge is dropped when the session deleted the `IfcRel…` record
     *    that produced it. The graph carries `relationshipId` per edge, so this
     *    is exact rather than inferred.
     * 2. An edge to or from a tombstoned entity is dropped. Deleting a storey
     *    has to stop answering "this wall is in that storey".
     * 3. Queued relationships are added. Deleting a queued relationship forgets
     *    it outright, so there is no tombstone case to handle on this side.
     *
     * `forward` walks Relating → Related (a storey to its elements, a whole to
     * its parts); `inverse` walks back.
     */
    related(ref: EntityRef, relType: string, direction: 'forward' | 'inverse'): EntityRef[] {
      const relEnum = QUERY_REL_TYPE_MAP[relType];
      if (relEnum === undefined) return [];
      const pending = overlay();
      // A deleted entity relates to nothing (#2014 review).
      if (pending?.deleted.has(ref.expressId)) return [];
      const out: number[] = [];
      const seen = new Set<number>();
      const take = (expressId: number): void => {
        if (pending?.deleted.has(expressId) || seen.has(expressId)) return;
        seen.add(expressId);
        out.push(expressId);
      };
      const isDeleted = pending
        ? (id: number) => pending.deleted.has(id) || pending.supersededRelationshipIds.has(id)
        : () => false;
      for (const id of extractExactRelatedIds(store, ref.expressId, relType, direction, isDeleted)) take(id);
      for (const edge of pending?.relationshipEdges(ref.expressId, relType) ?? []) {
        if (edge.direction === direction) take(edge.targetId);
      }
      return out.map((expressId: number) => ({ modelId: ref.modelId, expressId }));
    },
    decomposes(ref: EntityRef): EntityRef[] {
      const view = liveView();
      // A host may fold in an overlay without a writable view; `related` reads that one.
      if (!view && overlay()) return walkRelatedParts(ref, adapter.related);
      const isDeleted = view ? (id: number) => view.isDeleted(id) : () => false;
      return walkDecomposes(store, ref, resolveHeadlessDecomposeOverlay(store, view ?? null), isDeleted);
    },
  };
  return adapter;
}
