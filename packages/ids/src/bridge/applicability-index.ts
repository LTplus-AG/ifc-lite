/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Broadphase candidate supersets for non-entity IDS applicability facets
 * (`property`, `classification`, `material`, `partOf`).
 *
 * Correctness invariant: every method MUST return either
 *   1. a SUPERSET of all entities in `getAllEntityIds()` that can pass the
 *      corresponding facet, in the EXACT order of `getAllEntityIds()`, or
 *   2. `undefined`, causing the validator to fall back to `getAllEntityIds()`.
 *
 * The confirmation loop in `validator.ts` stays the sole judge of every
 * candidate, so over-inclusion only costs extra confirmations and never
 * alters verdicts or ordering; under-inclusion is forbidden.
 *
 * Lifetime: instantiated once per `createDataAccessor` call (one validation
 * run), never cached on the `IfcDataStore`, so edits, undo, model close, or
 * store replacement can never observe stale buckets.
 */

import { isKnownType, type IfcDataStore } from '@ifc-lite/parser';
import {
  RelationshipType,
  sourceEntityClasses,
  type RelationshipEdges,
} from '@ifc-lite/data';

import type { IFCDataAccessor, PartOfRelation } from '../types.js';
import { PARTOF_REL_MAP } from './ancestors.js';
import type { ExternalReferenceContext } from './classifications.js';
import type { EntityVisibilityView } from './entity-visibility.js';
import { isTypeObjectClass } from './properties.js';
import type { PropertyOverlayResolver } from './property-overlay-resolver.js';

const ALL_PARTOF_REL_TYPES: readonly RelationshipType[] = [
  RelationshipType.Aggregates,
  RelationshipType.AssignsToGroup,
  RelationshipType.ContainsElements,
  RelationshipType.Nests,
  RelationshipType.VoidsElement,
  RelationshipType.FillsElement,
];

const PROPERTY_REL_TYPES: readonly RelationshipType[] = [
  RelationshipType.DefinesByProperties,
  RelationshipType.DefinesByType,
];

/**
 * Relationships whose list at attribute 5 may name property sets. The property
 * read falls back to `extractTypeEntityOwnProperties`, which reads that list on
 * any class: `IfcRelDeclares.RelatedDefinitions` may hold them by schema.
 */
const PROPERTY_LIST_REL_CLASSES = new Set(['IFCRELDECLARES', 'IFCRELAGGREGATES', 'IFCRELNESTS']);

type BroadphaseMethods = Pick<
  IFCDataAccessor,
  | 'getEntitiesWithProperties'
  | 'getEntitiesWithClassifications'
  | 'getEntitiesWithMaterials'
  | 'getEntitiesWithPartOf'
>;

function isTabularStore(store: IfcDataStore): boolean {
  return store.sourceKind === undefined
    ? store.schemaVersion === 'IFC5'
    : store.sourceKind === 'tabular';
}

/**
 * Verify that `store.relationships.inverse` exposes intact CSR columns rather
 * than a closure-only mock/facade or an incomplete `onSpatialReady` store.
 */
function readableInverseEdges(store: IfcDataStore): RelationshipEdges | undefined {
  if (store.relationshipsPending) return undefined;
  const inv = store.relationships?.inverse;
  if (
    !inv
    || !(inv.offsets instanceof Map)
    || !(inv.counts instanceof Map)
    || !(inv.edgeTypes instanceof Uint16Array)
    || !(inv.edgeTargets instanceof Uint32Array)
    || inv.offsets.size !== inv.counts.size
  ) {
    return undefined;
  }
  return inv;
}

/**
 * Does the file use one record number twice? `byId` then answers with the last
 * record only, while the full enumeration lists the entity once per record.
 */
function hasRepeatedIds(store: IfcDataStore): boolean {
  // @raw-entity-enumeration-ok compares source record numbers only; no entity is selected here
  const { byId, byType } = store.entityIndex;
  if ('getColumns' in byId && typeof byId.getColumns === 'function') {
    const ids = (byId as { getColumns(): { expressIds: Uint32Array } }).getColumns().expressIds; // sorted
    for (let i = 1; i < ids.length; i++) if (ids[i] === ids[i - 1]) return true;
    return false;
  }
  let records = 0;
  for (const ids of byType.values()) records += ids.length;
  return records !== byId.size;
}

/** Add every entity ID having at least one inverse edge in `relTypes`. */
function collectEntitiesWithInverseRel(
  inv: RelationshipEdges,
  relTypes: readonly RelationshipType[],
  out: Set<number>
): void {
  const { offsets, counts, edgeTypes } = inv;
  const edgeLen = edgeTypes.length;
  if (edgeLen === 0 || relTypes.length === 0) return;

  if (relTypes.length === 1) {
    const targetType = relTypes[0];
    for (const [id, offset] of offsets) {
      const count = counts.get(id) ?? 0;
      const end = Math.min(offset + count, edgeLen);
      for (let i = offset; i < end; i++) {
        if (edgeTypes[i] === targetType) {
          out.add(id);
          break;
        }
      }
    }
    return;
  }

  const typeSet = new Set<number>(relTypes);
  for (const [id, offset] of offsets) {
    const count = counts.get(id) ?? 0;
    const end = Math.min(offset + count, edgeLen);
    for (let i = offset; i < end; i++) {
      if (typeSet.has(edgeTypes[i])) {
        out.add(id);
        break;
      }
    }
  }
}

/**
 * Expand a seed set of owners (for classifications or materials) to include
 * every occurrence typed by a seed via `IfcRelDefinesByType` (forward edge:
 * type -> occurrence). Seed type objects remain in the set too.
 */
function expandTypeInstances(store: IfcDataStore, seedSet: Set<number>): void {
  const rels = store.relationships;
  if (!rels?.getRelated || seedSet.size === 0) return;
  const seeds = Array.from(seedSet);
  for (let i = 0; i < seeds.length; i++) {
    const instances = rels.getRelated(seeds[i], RelationshipType.DefinesByType, 'forward');
    for (let j = 0; j < instances.length; j++) {
      seedSet.add(instances[j]);
    }
  }
}

/**
 * Intersect `candidates` with the effective entity population in the EXACT
 * order produced by `iterateEffectiveEntities(store, entityVisibility)`.
 *
 * On STEP stores, walks only the `entityIndex.byType` buckets touched by
 * `candidates` (skipping untouched geometry buckets like `IFCCARTESIANPOINT`
 * without even materializing lazy buckets).
 */
function orderEffectiveCandidates(
  store: IfcDataStore,
  entityVisibility: EntityVisibilityView | undefined,
  candidates: ReadonlySet<number>,
  repeatedIds: () => boolean
): number[] {
  if (!store.entityIndex || candidates.size === 0) return [];

  const created = entityVisibility
    ? Array.from(entityVisibility.readNewEntityKinds?.() ?? entityVisibility.getNewEntities())
    : [];
  const createdIds = created.length > 0 ? new Set(created.map((e) => e.expressId)) : null;

  // Tabular store (IFCX / IFC5): `entityIndex.byType` is empty and
  // `store.entities.expressId` is the canonical row order.
  // @raw-entity-enumeration-ok mirrors iterateEffectiveEntities' tabular domain check; membership applies entityVisibility below
  const byType = store.entityIndex.byType;
  const tabularRows = byType.size === 0 && isTabularStore(store)
    ? store.entities?.expressId
    : undefined;

  if (tabularRows) {
    const out: number[] = [];
    for (let i = 0; i < tabularRows.length; i++) {
      const expressId = tabularRows[i];
      if (
        expressId === 0
        || !candidates.has(expressId)
        || createdIds?.has(expressId)
        || entityVisibility?.isDeleted(expressId)
      ) {
        continue;
      }
      // @raw-entity-enumeration-ok point lookup matching iterateEffectiveEntities' class check
      const sourceType = (store.entityIndex.byId.get(expressId)
        ?? store.deferredEntityIndex?.get(expressId))?.type
        ?? store.entities?.getTypeName(expressId);
      if (!sourceType || sourceType === 'Unknown') continue;
      out.push(expressId);
    }
    for (let i = 0; i < created.length; i++) {
      const expressId = created[i].expressId;
      if (!candidates.has(expressId) || entityVisibility?.isDeleted(expressId)) continue;
      out.push(expressId);
    }
    return out;
  }

  // STEP store: find only the `byType` keys that hold at least one candidate.
  // @raw-entity-enumeration-ok point lookup of each candidate's source class to avoid scanning untouched buckets; visibility is applied below
  const byId = store.entityIndex.byId;
  const touchedTypes = new Set<string>();
  let needFullByTypeScan = repeatedIds();

  for (const id of needFullByTypeScan ? [] : candidates) {
    if (id === 0 || entityVisibility?.isDeleted(id)) continue;
    const ref = byId?.get(id);
    if (ref && typeof ref.type === 'string' && ref.type.length > 0) {
      const upper = ref.type.toUpperCase();
      if (byType.has(upper)) {
        touchedTypes.add(upper);
      } else if (byType.has(ref.type)) {
        touchedTypes.add(ref.type);
      } else if (!store.deferredEntityIndex?.get(id)) {
        needFullByTypeScan = true;
        break;
      }
    } else if (!store.deferredEntityIndex?.get(id)) {
      if (!byId || (byType.size > 0 && 'size' in byId && (byId as { size: number }).size === 0)) {
        needFullByTypeScan = true;
        break;
      }
    }
  }

  const out: number[] = [];
  for (const sourceType of byType.keys()) {
    if (!needFullByTypeScan && !touchedTypes.has(sourceType)) continue;
    const ids = byType.get(sourceType);
    if (!ids) continue;
    for (let i = 0; i < ids.length; i++) {
      const expressId = ids[i];
      if (expressId === 0 || !candidates.has(expressId) || entityVisibility?.isDeleted(expressId)) {
        continue;
      }
      out.push(expressId);
    }
  }
  for (let i = 0; i < created.length; i++) {
    const expressId = created[i].expressId;
    if (!candidates.has(expressId) || entityVisibility?.isDeleted(expressId)) continue;
    out.push(expressId);
  }
  return out;
}

/**
 * Create the four optional broadphase narrowing methods for `createDataAccessor`.
 */
export function createApplicabilityBroadphase(
  store: IfcDataStore,
  propertyOverlay: PropertyOverlayResolver | undefined,
  entityVisibility: EntityVisibilityView | undefined,
  getExternalReferences: () => ExternalReferenceContext
): BroadphaseMethods {
  let repeated: boolean | undefined;
  const repeatedIds = () => (repeated ??= hasRepeatedIds(store));
  return {
    getEntitiesWithProperties(): number[] | undefined {
      // An opaque property overlay can add properties to arbitrary entities
      // (including newly created ones) not indexed in the base store.
      if (propertyOverlay) return undefined;
      const inv = readableInverseEdges(store);
      if (!inv) return undefined;

      const hasSource = Boolean(store.source?.length);
      const tabular = isTabularStore(store);
      // On source-empty non-tabular stores (e.g. server-parsed or mock stores)
      // `properties.getForEntity` / `quantities.getForEntity` may read closure
      // maps whose keys are not exposed in `entityIndex`. Fall back safely.
      if (!hasSource && !tabular && !store.onDemandPropertyMap && !store.onDemandQuantityMap) {
        return undefined;
      }

      const candidates = new Set<number>();
      if (store.properties?.entityIndex) {
        for (const id of store.properties.entityIndex.keys()) candidates.add(id);
      }
      if (store.quantities?.entityIndex) {
        for (const id of store.quantities.entityIndex.keys()) candidates.add(id);
      }
      if (store.onDemandPropertyMap) {
        for (const id of store.onDemandPropertyMap.keys()) candidates.add(id);
      }
      if (store.onDemandQuantityMap) {
        for (const id of store.onDemandQuantityMap.keys()) candidates.add(id);
      }
      collectEntitiesWithInverseRel(inv, PROPERTY_REL_TYPES, candidates);

      if (hasSource && store.entityIndex) {
        // Type objects can own HasPropertySets (ordinary, quantity, predefined)
        // directly without IfcRelDefinesByProperties, and IfcMaterial can own
        // IfcMaterialProperties / IfcExtendedMaterialProperties directly.
        // A class no schema knows may be a type object under another name.
        // @raw-entity-enumeration-ok narrows to type-object and material classes; visibility is applied in orderEffectiveCandidates
        const byType = store.entityIndex.byType;
        for (const typeName of sourceEntityClasses(store)) {
          const upper = typeName.toUpperCase();
          if (
            upper === 'IFCMATERIAL'
            || PROPERTY_LIST_REL_CLASSES.has(upper)
            || isTypeObjectClass(typeName)
            || !isKnownType(typeName)
          ) {
            const ids = byType.get(typeName);
            if (!ids) continue;
            for (let i = 0; i < ids.length; i++) candidates.add(ids[i]);
          }
        }
      }

      return orderEffectiveCandidates(store, entityVisibility, candidates, repeatedIds);
    },

    getEntitiesWithClassifications(): number[] | undefined {
      const inv = readableInverseEdges(store);
      if (!inv) return undefined;

      const candidates = new Set<number>();
      if (store.onDemandClassificationMap) {
        for (const id of store.onDemandClassificationMap.keys()) candidates.add(id);
      }
      collectEntitiesWithInverseRel(inv, [RelationshipType.AssociatesClassification], candidates);
      if (store.resolvedClassifications) {
        for (const id of store.resolvedClassifications.keys()) candidates.add(id);
      }

      // Non-rooted resources (IfcMaterial, IfcProfileDef, ...) can be
      // classified via IfcExternalReferenceRelationship.RelatedResourceObjects.
      if (store.source?.length) {
        const ext = getExternalReferences();
        for (let i = 0; i < ext.relationshipIds.length; i++) {
          const erEntity = ext.read(ext.relationshipIds[i]);
          const related = erEntity?.attributes?.[3];
          if (!Array.isArray(related)) continue;
          for (let j = 0; j < related.length; j++) {
            const target = related[j];
            if (typeof target === 'number') candidates.add(target);
          }
        }
      }

      expandTypeInstances(store, candidates);
      return orderEffectiveCandidates(store, entityVisibility, candidates, repeatedIds);
    },

    getEntitiesWithMaterials(): number[] | undefined {
      const inv = readableInverseEdges(store);
      if (!inv) return undefined;

      const candidates = new Set<number>();
      if (store.onDemandMaterialMap) {
        for (const id of store.onDemandMaterialMap.keys()) candidates.add(id);
      }
      collectEntitiesWithInverseRel(inv, [RelationshipType.AssociatesMaterial], candidates);
      if (store.resolvedMaterials) {
        for (const id of store.resolvedMaterials.keys()) candidates.add(id);
      }

      expandTypeInstances(store, candidates);
      return orderEffectiveCandidates(store, entityVisibility, candidates, repeatedIds);
    },

    getEntitiesWithPartOf(
      relation: PartOfRelation,
      anyRelation?: boolean
    ): number[] | undefined {
      const inv = readableInverseEdges(store);
      if (!inv) return undefined;

      const relTypes = anyRelation ? ALL_PARTOF_REL_TYPES : PARTOF_REL_MAP[relation];
      if (!relTypes || relTypes.length === 0) return undefined;

      const candidates = new Set<number>();
      collectEntitiesWithInverseRel(inv, relTypes, candidates);
      return orderEffectiveCandidates(store, entityVisibility, candidates, repeatedIds);
    },
  };
}
