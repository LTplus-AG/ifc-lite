/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import type { EntityRef } from './types.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { MAX_SEPARATORS, refuseTooWideAtLoad } from './columnar-source-read.js';
import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import type { CompactEntityIndex } from './compact-entity-index.js';
import { compactEntityIndexFromColumns } from './compact-entity-index-transport.js';
import { buildCompactEntityIndexAsync } from './compact-entity-index.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import { selectEntityColumns } from './select-entity-columns.js';
import { getInheritanceChain, isKnownType } from './ifc-schema.js';
import {
  GEOMETRY_TYPES, SPATIAL_TYPES, getHierarchyRelTypes, PROPERTY_REL_TYPES,
  PROPERTY_ENTITY_TYPES, PROPERTY_CONTAINER_TYPES, ASSOCIATION_REL_TYPES, isIfcTypeLikeEntity,
  REPORTED_HELPER_TYPES,
  REL_TYPE_MAP, SECONDARY_REL_TYPE_MAP,
} from './columnar-parser-indexes.js';
import { reportedRecords } from './record-width.js';
import { buildDropCensus, type DropCensus, type DropCategory } from './drop-census.js';
import { collectPrimaryRowIndices, createDeferredRowPredicate, findReplacedEntityRows } from './repeated-express-ids.js';

export type ColumnarEntityInput = EntityRef[] | ScannedEntityColumns;

// Fail loud, once, if the schema registry cannot derive IfcRoot descent at
// all — a broken/empty generated registry would otherwise make every
// `isSubtypeOfAny(upper, ROOT_TYPES)` check silently return false, and
// every non-product, non-group IfcRoot entity would fall to CAT_SKIP with
// no error (#4204). IFCWALL is a stand-in for "the registry loaded and its
// inheritance chain reaches the root at all", not a claim about walls
// specifically.
//
// Exported (only) so `test/root-derivation-guard-4204.test.ts` can call it
// directly against a mocked `ifc-schema.js` and prove the throw path
// actually fires — the module-level `rootDerivationVerified` latch means a
// real parse elsewhere in the same test file would otherwise make this a
// permanent no-op.
let rootDerivationVerified = false;
export function assertRootDerivationIsLive(): void {
  if (rootDerivationVerified) return;
  const chain = getInheritanceChain('IFCWALL').map(c => c.toUpperCase());
  if (!chain.includes('IFCROOT')) {
    throw new Error(
      'IfcRoot-descendant retention (#4204) derives from the schema registry, and its ' +
      "sanity check failed: getInheritanceChain('IFCWALL') did not reach IFCROOT " +
      `(got: [${chain.join(', ')}]). This would silently CAT_SKIP every IfcRoot ` +
      'descendant instead of retaining it — refusing to parse rather than drop entities silently.'
    );
  }
  rootDerivationVerified = true;
}

/** Shared categorization for scanned objects and pre-pass columns. #3985 */
export async function prepareColumnarEntities(
  input: ColumnarEntityInput,
  deferPropertyAtomIndex: boolean,
  yieldIfNeeded: () => Promise<void>,
  /** `ParseOptions.lazyIndexes`: back `byType` with a `LazyByTypeMap` over the primary columns. */
  lazyIndexes = false,
  /** The bytes `input` points into. A record too wide to build is refused from
   * them (#14546). Unless it is a spatial container or a property or quantity
   * set, it enters no bucket, so it is no row of the entity table and gives no
   * edge. It stays in the id index: that lists the file's records, and an
   * export writes them back from it. Read only in the loop below, never in a
   * closure: the returned ones outlive the load and would keep the file (#2183). */
  source?: Uint8Array | IfcSourceBytes,
) {
  assertRootDerivationIsLive();

  // Single pass: build byType index AND categorize entities simultaneously.
  // Uses a type-name cache to avoid calling .toUpperCase() on 4.4M refs
  // (only ~776 unique type names in IFC4).
  const byType = new Map<string, number[]>();
  const typeUpperCache = new Map<string, string>();
  const getTypeUpper = (type: string) => {
      let upper = typeUpperCache.get(type);
      if (upper === undefined) {
          upper = type.toUpperCase();
          typeUpperCache.set(type, upper);
      }
      return upper;
  };

  // Non-product helper entities that on-demand extraction / StepExporter
  // need addressable in `byId`. These are not IfcProduct subtypes so the
  // schema-driven IFCPRODUCT subtype check below cannot capture them.
  // Without them, findPreferredGeometricRepresentationContextId() and
  // unitChoices() fail because the entities are missing from
  // the compact entity index.
  const RELEVANT_NON_PRODUCT_HELPERS = new Set([
      'IFCGEOMETRICREPRESENTATIONCONTEXT', 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
      'IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT',
      'IFCDERIVEDUNIT', 'IFCDERIVEDUNITELEMENT', 'IFCMEASUREWITHUNIT',
      'IFCDIMENSIONALEXPONENTS',
      'IFCMAPCONVERSION', 'IFCPROJECTEDCRS',
      'IFCMATERIALLAYER', 'IFCMATERIALLAYERSET', 'IFCMATERIALLAYERSETUSAGE',
      'IFCMATERIALCONSTITUENTSET', 'IFCMATERIALCONSTITUENT',
      'IFCMATERIALPROFILESET', 'IFCMATERIALPROFILE', 'IFCMATERIAL',
      'IFCCLASSIFICATION', 'IFCCLASSIFICATIONREFERENCE',
      'IFCDOCUMENTINFORMATION', 'IFCDOCUMENTREFERENCE',
  ]);

  // Schema-driven inclusion: every IfcRoot descendant belongs in the
  // EntityTable — not just IfcProduct subtypes. The previous rule tested
  // IFCPRODUCT specifically plus an `IFCREL` name-prefix test, so anything
  // rooted but neither a product nor named "IfcRel*" (IfcTask, IfcActor,
  // IfcCostItem, IfcResource, IfcStructural*, IfcProjectLibrary,
  // IfcPropertySetTemplate, …) fell through to CAT_SKIP and stayed
  // unaddressable: `getGlobalId`/`getTypeName` answered '' / 'Unknown' for
  // them (#4204).
  //
  // IfcRelationship is itself an IfcRoot subtype, so for every entity the
  // schema registry actually knows, `isSubtypeOfAny(upper, ROOT_TYPES)`
  // alone covers what the old `IFCREL` prefix test covered. But it does
  // NOT fully subsume that test lexically: `IfcRelaxation` is a real
  // IFC2X3 entity (a prestressing/material-property resource, not a
  // relationship — `entities-ifc2x3.ts` records `parent: undefined,
  // source: "Ifc2x3.MaterialPropertyResource"`) that happens to start
  // with "IfcRel" and matched the old rule lexically without ever being
  // an IfcRoot descendant. And any name absent from the bundled registry
  // — a vendor extension such as `IfcRelSomethingCustom` — makes
  // `getInheritanceChain` return `[]`, so the schema-derived check alone
  // answers `false` for it even though the old lexical test retained it.
  // Keep both: the schema-derived check for its added coverage, the
  // `IFCREL` prefix as the safety net for names the registry can't
  // resolve.
  const ROOT_TYPES = new Set(['IFCROOT']);

  // IfcGroup family (IfcZone, IfcSystem, IfcDistributionSystem,
  // IfcBuildingSystem, IfcDistributionCircuit, …). These are NOT
  // IfcProduct subtypes, so without an explicit branch they fall through
  // to CAT_SKIP and never enter the EntityTable — leaving their Name
  // unresolvable (`getName` → '') and making them invisible to
  // `getByType`. The Relationships card then shows "Group #<id>" and the
  // lens/lists can't surface them. Route them into their own bucket so we
  // can extract Name/LongName/ObjectType for the group label (#1075).
  const GROUP_ROOTS = new Set(['IFCGROUP']);

  // Category constants for the lookup cache
  const CAT_SKIP = 0, CAT_SPATIAL = 1, CAT_GEOMETRY = 2, CAT_HIERARCHY_REL = 3,
        CAT_PROPERTY_REL = 4, CAT_PROPERTY_ENTITY = 5, CAT_ASSOCIATION_REL = 6,
        CAT_TYPE_OBJECT = 7, CAT_RELEVANT = 8, CAT_GROUP = 9;


  /** Returns true if `upper` (already uppercased) is a subtype of any type in `set`. */
  function isSubtypeOfAny(upper: string, set: Set<string>): boolean {
      const chain = getInheritanceChain(upper);
      return chain.some(ancestor => set.has(ancestor.toUpperCase()));
  }

  const hierarchyRelTypes = getHierarchyRelTypes();

  function getCategory(upper: string): number {
    if (SPATIAL_TYPES.has(upper) || isSubtypeOfAny(upper, SPATIAL_TYPES)) return CAT_SPATIAL;
    if (GEOMETRY_TYPES.has(upper) || isSubtypeOfAny(upper, GEOMETRY_TYPES)) return CAT_GEOMETRY;
    if (hierarchyRelTypes.has(upper)) return CAT_HIERARCHY_REL;
    if (PROPERTY_REL_TYPES.has(upper)) return CAT_PROPERTY_REL;
    if (PROPERTY_ENTITY_TYPES.has(upper)) return CAT_PROPERTY_ENTITY;
    if (ASSOCIATION_REL_TYPES.has(upper)) return CAT_ASSOCIATION_REL;
    if (isIfcTypeLikeEntity(upper)) return CAT_TYPE_OBJECT;
    if (isSubtypeOfAny(upper, GROUP_ROOTS)) return CAT_GROUP;
    if (
      RELEVANT_NON_PRODUCT_HELPERS.has(upper)
      || isSubtypeOfAny(upper, ROOT_TYPES)
      || upper.startsWith('IFCREL')
    ) return CAT_RELEVANT;
    return CAT_SKIP;
  }

  const isPropertyAtom = (upper: string) => getCategory(upper) === CAT_PROPERTY_ENTITY && !PROPERTY_CONTAINER_TYPES.has(upper);
  const refs = Array.isArray(input) ? input : undefined;
  const columns = Array.isArray(input) ? undefined : input;
  const repeatedExpressIds = findReplacedEntityRows(input);
  const replacedRows = repeatedExpressIds?.replacedRows;
  const isDeferredRow = repeatedExpressIds ? createDeferredRowPredicate(input, repeatedExpressIds.winnerRowById, (t) => isPropertyAtom(getTypeUpper(t))) : undefined;
  const useLazyByType = lazyIndexes && replacedRows === undefined && columns !== undefined
    && columns.typeIndices instanceof Uint16Array
    && columns.typeStrings.length <= 0x10000;
  const primaryTypeOrder: string[] = [];
  const count = refs ? refs.length : columns!.expressIds.length;
  const spatialRefs: EntityRef[] = [];
  const geometryRefs: EntityRef[] = [];
  const relationshipRefs: EntityRef[] = [];
  const propertyRelRefs: EntityRef[] = [];
  const propertySetIds = new Set<number>();
  const quantitySetIds = new Set<number>();
  const propertyAtomRefs: EntityRef[] = [];
  const deferredRows: number[] = [];
  let propertyAtomCount = 0;
  const associationRelRefs: EntityRef[] = [];
  const typeObjectRefs: EntityRef[] = [];
  const otherRelevantRefs: EntityRef[] = [];
  const groupRefs: EntityRef[] = [];

  // Semantic drop census (#4208) accumulators. Labels mirror the CAT_*
  // constants above by index — keep the two in sync.
  const CAT_LABELS: DropCategory[] = [
    'skip', 'spatial', 'geometry', 'hierarchy-rel', 'property-rel',
    'property-entity', 'association-rel', 'type-object', 'relevant', 'group',
  ];
  const censusCategoryByType = new Map<string, DropCategory>();
  const censusKnownByType = new Map<string, boolean>();
  const censusRootDescendantByType = new Map<string, boolean>();
  const censusRelSeenTypes = new Set<string>();
  const censusRelUnindexedTypes = new Set<string>();
  const censusRefusedByType = new Map<string, number>();
  const countRefused = (typeUpper: string) => {
    censusRefusedByType.set(typeUpper, (censusRefusedByType.get(typeUpper) ?? 0) + 1);
  };

  // This load's own, also if another load of the same source starts meanwhile.
  const reported = reportedRecords(source);
  const refAt = (i: number): EntityRef => refs ? refs[i] : {
    expressId: columns!.expressIds[i], type: columns!.typeStrings[columns!.typeIndices[i]],
    byteOffset: columns!.byteOffsets[i], byteLength: columns!.byteLengths[i], lineNumber: 0,
  };

  // Different pre-pass slots (or spellings in an object scan) can name one
  // class. Bind slots on first use so unused names stay absent and key order
  // follows the records, even when the type dictionary is in another order.
  interface TypeBucket {
    upper: string;
    cat: number;
    atom: boolean;
    ids: number[] | undefined;
    scanned: number;
  }
  const buckets = new Map<string, TypeBucket>();
  const slots = new Array<TypeBucket | undefined>(columns?.typeStrings.length ?? 0);
  function bucketFor(type: string): TypeBucket {
    const upper = getTypeUpper(type);
    const existing = buckets.get(upper);
    if (existing) return existing;
    const cat = getCategory(upper);
    const atom = cat === CAT_PROPERTY_ENTITY && !PROPERTY_CONTAINER_TYPES.has(upper);
    let ids: number[] | undefined;
    if (!deferPropertyAtomIndex || !atom) {
      if (useLazyByType) primaryTypeOrder.push(upper);
      else {
        ids = [];
        byType.set(upper, ids);
      }
    }

    censusCategoryByType.set(upper, CAT_LABELS[cat]);
    censusKnownByType.set(upper, isKnownType(upper));
    // Same inheritance walk `isSubtypeOfAny` uses above, reused here to
    // tell "a resource record with no GlobalId" (never IfcRoot) apart
    // from "an entity with its own identity that still got dropped" —
    // see ClassCensusEntry.isRootDescendant in drop-census.ts.
    censusRootDescendantByType.set(
      upper,
      getInheritanceChain(upper).some(ancestor => ancestor.toUpperCase() === 'IFCROOT'),
    );
    if (upper.startsWith('IFCREL')) {
      censusRelSeenTypes.add(upper);
      // Being admitted to `relationshipRefs` is not the same as being
      // indexed: the schema-derived hierarchy gate intentionally includes
      // a scoped remainder that has no RelationshipType yet, and the parser
      // loop emits no edge for those names. Keep the census tied to actual
      // downstream routing so that remainder stays visible (#4205/#4208).
      const hasHierarchyEdge =
        Object.prototype.hasOwnProperty.call(REL_TYPE_MAP, upper)
        || Object.prototype.hasOwnProperty.call(SECONDARY_REL_TYPE_MAP, upper);
      const isIndexed = cat === CAT_PROPERTY_REL
        || cat === CAT_ASSOCIATION_REL
        || (cat === CAT_HIERARCHY_REL && hasHierarchyEdge);
      if (!isIndexed) {
        censusRelUnindexedTypes.add(upper);
      }
    }

    const bucket = { upper, cat, atom, ids, scanned: 0 };
    buckets.set(upper, bucket);
    return bucket;
  }

  for (let i = 0; i < count; i++) {
    if ((i & 0x3FF) === 0) await yieldIfNeeded();
    if (replacedRows?.has(i)) {
      if (deferPropertyAtomIndex && isDeferredRow!(i)) {
        propertyAtomCount++;
        if (refs) propertyAtomRefs.push(refs[i]); else deferredRows.push(i);
      }
      continue;
    }
    let bucket: TypeBucket | undefined;
    if (columns) {
      const slot = columns.typeIndices[i];
      bucket = slots[slot];
      if (!bucket) {
        bucket = bucketFor(columns.typeStrings[slot]);
        slots[slot] = bucket;
      }
    } else {
      bucket = bucketFor(refs![i].type);
    }
    const { upper, cat, atom } = bucket;
    const id = refs ? refs[i].expressId : columns!.expressIds[i];
    bucket.ids?.push(id);

    // Count even deferred and skipped records.
    bucket.scanned++;

    // Short records in index-only categories need no EntityRef for a width check.
    const long = (refs ? refs[i].byteLength : columns!.byteLengths[i]) > MAX_SEPARATORS;
    if (atom) {
      // Only reported: a property is no row, and it stays in the id index.
      if (long && source !== undefined && refuseTooWideAtLoad(source, refAt(i), reported)) countRefused(upper);
      propertyAtomCount++;
      if (deferPropertyAtomIndex) {
        if (refs) propertyAtomRefs.push(refs[i]);
        else deferredRows.push(i);
      }
      continue;
    }
    // Helper records still remain in both complete indexes. They do not need
    // a transient EntityRef merely to copy their numeric fields back out.
    // Nor are they checked for width, those of REPORTED_HELPER_TYPES aside: a
    // long geometry list is normal here, and the geometry pass counts what it
    // refuses.
    if (cat === CAT_SKIP) {
      if (long && source !== undefined && REPORTED_HELPER_TYPES.has(upper)) refuseTooWideAtLoad(source, refAt(i), reported);
      continue;
    }
    if (cat === CAT_PROPERTY_ENTITY) {
      if (long && source !== undefined) refuseTooWideAtLoad(source, refAt(i), reported);
      // Refused or not: a cache rebuilds these links from the relationship and
      // the id index, and a fresh load must give the same ones.
      if (upper === 'IFCPROPERTYSET') propertySetIds.add(id);
      else if (upper === 'IFCELEMENTQUANTITY') quantitySetIds.add(id);
      continue;
    }
    const ref = refAt(i);
    const refused = source !== undefined && refuseTooWideAtLoad(source, ref, reported);
    // A refused container is reported and keeps its row: without one, the valid
    // records under it would drop out of the spatial hierarchy. The hierarchy
    // says what a container is; CAT_SPATIAL lacks IfcSpatialZone.
    if (refused && !isSpatialStructureType(IfcTypeEnumFromString(ref.type))) {
      countRefused(upper);
      continue;
    }
    if (cat === CAT_SPATIAL) spatialRefs.push(ref);
    else if (cat === CAT_GEOMETRY) geometryRefs.push(ref);
    else if (cat === CAT_HIERARCHY_REL) relationshipRefs.push(ref);
    else if (cat === CAT_PROPERTY_REL) propertyRelRefs.push(ref);
    else if (cat === CAT_ASSOCIATION_REL) associationRelRefs.push(ref);
    else if (cat === CAT_TYPE_OBJECT) typeObjectRefs.push(ref);
    else if (cat === CAT_GROUP) groupRefs.push(ref);
    else if (cat === CAT_RELEVANT) otherRelevantRefs.push(ref);
  }

  const isPrimary = (type: string) => { const u = getTypeUpper(type); const b = buckets.get(u); return b ? !b.atom : !isPropertyAtom(u); };
  const censusScannedByType = new Map<string, number>();
  for (const [upper, bucket] of buckets) censusScannedByType.set(upper, bucket.scanned);
  const indexedCount = count - (deferPropertyAtomIndex ? propertyAtomCount : 0);
  const dropCensus: DropCensus = buildDropCensus({
    scannedByType: censusScannedByType,
    refusedByType: censusRefusedByType,
    categoryByType: censusCategoryByType,
    knownByType: censusKnownByType,
    rootDescendantByType: censusRootDescendantByType,
    alwaysRelevantTypes: RELEVANT_NON_PRODUCT_HELPERS,
    relSeenTypes: censusRelSeenTypes,
    relUnindexedTypes: censusRelUnindexedTypes,
  });
  let lazyByTypeCache: Map<string, number[]> | undefined;
  return {
    get byType(): Map<string, number[]> {
      if (!lazyByTypeCache) {
        lazyByTypeCache = useLazyByType ? new LazyByTypeMap(columns!, primaryTypeOrder) : byType;
      }
      return lazyByTypeCache;
    },
    getTypeUpper, indexedCount, propertyAtomCount, dropCensus, repeatedExpressIds,
    spatialRefs, geometryRefs, relationshipRefs, propertyRelRefs,
    propertySetIds, quantitySetIds, associationRelRefs, typeObjectRefs, otherRelevantRefs, groupRefs,
    buildByType(primaryIndex: CompactEntityIndex): Map<string, number[]> {
      return useLazyByType ? new LazyByTypeMap(primaryIndex.getColumns(), primaryTypeOrder) : byType;
    },
    async buildPrimaryIndex() {
      if (refs) return buildCompactEntityIndexAsync(deferPropertyAtomIndex ? refs.filter((ref, i) => isDeferredRow ? !isDeferredRow(i) : isPrimary(ref.type)) : refs);
      if (!deferPropertyAtomIndex || propertyAtomCount === 0) return compactEntityIndexFromColumns({
        ...columns!, typeIndices: columns!.typeIndices instanceof Uint16Array
          ? columns!.typeIndices : Uint16Array.from(columns!.typeIndices),
      });
      return isDeferredRow ? selectEntityColumns(columns!, indexedCount, undefined, collectPrimaryRowIndices(count, isDeferredRow)) : selectEntityColumns(columns!, indexedCount, isPrimary);
    },
    async buildDeferredIndex() {
      if (!deferPropertyAtomIndex || propertyAtomCount === 0) return undefined;
      if (refs) return buildCompactEntityIndexAsync(propertyAtomRefs, undefined, 1024, 2);
      return selectEntityColumns(columns!, propertyAtomCount, undefined, deferredRows, 1024, 2);
    },
  };
}
