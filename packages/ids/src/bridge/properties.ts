/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  type IfcDataStore,
  extractPropertiesOnDemand,
  extractTypePropertiesOnDemand,
  extractTypeEntityOwnProperties,
  extractMaterialPropertiesForMaterialId,
  getInheritanceChainAcrossSchemas,
} from '@ifc-lite/parser';
import { RelationshipType, exactTypeName } from '@ifc-lite/data';

import type { PropertySetInfo } from '../types.js';
import {
  type PropertySetSources,
  combineOwnAndInheritedSources,
  mergePredefinedSources,
  partitionPropertySets,
  projectSingleOwnerSources,
  readInheritedPredefinedRecords,
  readOwnPredefinedRecords,
  readTypeOwnPredefinedRecords,
} from './predefined-property-sets.js';
import { projectProperty, type RawProp } from './project-property.js';
import {
  type QuantitySetRecord,
  appendQuantitySets,
  quantitySetInfo,
  typeEntityOwnQuantitySetInfos,
  typeOwnQuantitySets,
} from './quantity-sets.js';
import { resolveEntityMeasureScales, type EntityMeasureScales } from './units.js';

/**
 * IDS treats `IfcElementQuantity` (Qto_*) and `IfcPropertySet` (Pset_*)
 * uniformly — both surface as "property sets" with named values. The
 * parser stores them in separate columnar tables, so we merge here.
 *
 * Surfaces three sources:
 *   1. The instance's own property sets (IfcPropertySet via
 *      IfcRelDefinesByProperties).
 *   2. Predefined property sets (IfcDoorPanelProperties etc.) where
 *      the entity's schema-defined attributes act as property names.
 *   3. Inherited property sets from `IfcRelDefinesByType`, predefined
 *      ones and quantity sets on the type included.
 *
 * Measure-typed properties are converted to base SI units per the
 * ENTITY'S OWN OWNING `IFCPROJECT`'s declared units — see
 * `resolveEntityMeasureScales` — so IDS literals (always metre / m² / m³)
 * compare correctly even for an entity belonging to a later `IFCPROJECT`
 * in a multi-project (federated-merge) file.
 *
 * `writtenWithoutUnit`, when given, receives by identity each entry that a
 * correction cannot edit in place (#7542, see property-overlay-resolver.ts).
 * The viewer writes a correction through `MutablePropertyView.setProperty`.
 * It edits a property that the entity's own property sets hold in place, and
 * keeps its `Unit`. For any other entry the view has nothing to edit, so the
 * correction becomes a new property with no unit. Such an entry is read and
 * written in the entity's project unit, whatever its own `Unit`. These are
 * every quantity (the entity's own, and a type object's own) and every entry
 * the entity inherits through `IfcRelDefinesByType`.
 */
export function collectAllPropertySets(
  store: IfcDataStore,
  expressId: number,
  writtenWithoutUnit?: Set<object>
): PropertySetInfo[] {
  const scales = resolveEntityMeasureScales(store, expressId);
  const typeName = resolveEntityTypeName(store, expressId);
  if (isTypeObjectClass(typeName) && store.source?.length) {
    return typeEntityOwnSets(store, expressId, typeName, scales, writtenWithoutUnit);
  }

  const instance = instancePropertySetSources(store, expressId, scales);
  const own: PropertySetSources = {
    ordinary: instance.ordinary,
    predefined: mergePredefinedSources(store, readOwnPredefinedRecords(store, expressId, scales), instance.predefined),
  };
  const firstQuantitySet = own.ordinary.length;
  appendQuantitySets(store, expressId, scales, own.ordinary);
  addEntries(own.ordinary, writtenWithoutUnit, firstQuantitySet);
  appendMaterialOwnPropertySets(store, expressId, typeName, scales, own.ordinary);

  const inherited = inheritedPropertySetSources(store, expressId, scales);
  addEntries(inherited.ordinary, writtenWithoutUnit);
  addEntries(inherited.predefined, writtenWithoutUnit);
  const out = combineOwnAndInheritedSources(own, inherited);

  if (out.length === 0) {
    return typeEntityOwnSets(store, expressId, typeName, scales, writtenWithoutUnit);
  }
  return out;
}

/** Adds the entries of `sets[from..]` to `into`, when given. */
function addEntries(
  sets: ReadonlyArray<{ properties: PropertySetInfo['properties'] }>,
  into: Set<object> | undefined,
  from = 0
): void {
  if (into) for (let i = from; i < sets.length; i++) for (const p of sets[i].properties) into.add(p);
}

const projectSet = (scales: EntityMeasureScales) =>
  (pset: { name: string; properties?: RawProp[] }): PropertySetInfo => ({
    name: pset.name,
    properties: (pset.properties || []).map((p) => projectProperty(p, scales)),
  });

function instancePropertySetSources(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PropertySetSources {
  let props = store.properties?.getForEntity?.(expressId) as
    | Array<{ name: string; globalId?: string; properties: RawProp[]; predefined?: true }>
    | undefined;
  if (!props || props.length === 0) {
    props = extractPropertiesOnDemand(store, expressId) as Array<{
      name: string;
      globalId?: string;
      properties: RawProp[];
      predefined?: true;
    }>;
  }
  if (!props || props.length === 0) return { ordinary: [], predefined: [] };

  return partitionPropertySets(props, projectSet(scales));
}

/**
 * `IfcMaterialProperties` (IFC4+) / `IfcExtendedMaterialProperties`
 * (IFC2X3) attach property sets directly to an `IfcMaterial`, not
 * through `IfcRelDefinesByProperties` like every other pset. When the
 * IDS applicability targets `IfcMaterial` itself (rather than an
 * element that merely uses one), those material-owned psets are the
 * ONLY property source available — without this, a property facet on
 * `IfcMaterial` always reports the pset missing regardless of content.
 *
 * Gated on the entity's own type so this never runs for the much more
 * common "element that has a material" shape; that path goes through
 * the material facet, not this one.
 */
function appendMaterialOwnPropertySets(
  store: IfcDataStore,
  expressId: number,
  typeName: string | undefined,
  scales: EntityMeasureScales,
  out: PropertySetInfo[]
): void {
  if (typeName?.toUpperCase() !== 'IFCMATERIAL') return;

  const groups = extractMaterialPropertiesForMaterialId(store, expressId);
  for (const group of groups) {
    for (const pset of group.psets) {
      if (out.some((p) => p.name === pset.name)) continue;
      out.push({
        name: pset.name,
        properties: pset.properties.map((p) => projectProperty(p as RawProp, scales)),
      });
    }
  }
}

/**
 * Raw IFC type name for an entity, falling back from the columnar
 * entity table (which only summarises "interesting" types — resource
 * -level entities like `IfcMaterial` resolve to `'Unknown'` there) to
 * `entityIndex.byId`. Mirrors `createDataAccessor`'s `getEntityType`;
 * duplicated rather than threaded through as a parameter because only
 * `collectAllPropertySets` needs a raw type check ahead of the accessor
 * existing. It reads it once, for the material and the type-object checks.
 */
function resolveEntityTypeName(store: IfcDataStore, expressId: number): string | undefined {
  const fromTable = store.entities ? exactTypeName(store.entities, expressId) : undefined;
  if (fromTable && fromTable !== 'Unknown') return fromTable;
  // @raw-entity-enumeration-ok point lookup for one source record to guard the parsed material-owned-property and type-object quantity projections; this helper projects source property sets and is not a live candidate/type enumeration
  const entry = store.entityIndex?.byId?.get(expressId);
  if (!entry) return undefined;
  return typeof entry === 'object' && 'type' in entry ? String((entry as { type: unknown }).type) : undefined;
}

function inheritedPropertySetSources(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PropertySetSources {
  // Source-backed extraction (WASM/columnar parse) first; it bails on stores
  // with no `source` buffer — i.e. server-parsed stores — so fall back to the
  // prebuilt property table keyed by the element's IfcTypeProduct id (issue
  // #1787), mirroring the Lists adapter's server-path type fallback.
  // Skip predefined records on the parser read so source-backed predefined
  // records are decoded once below with record identity, kind, and SI scaling.
  const inheritedPsets =
    extractTypePropertiesOnDemand(store, expressId, undefined, { includePredefined: false })?.properties ??
    typePropertySetsFromTable(store, expressId);
  // The type's quantity sets are inherited like its property sets (#7542):
  // `IfcTypeObject.HasPropertySets` holds both. Same two parse paths. The type
  // is resolved here and read once per type (`typeOwnQuantitySets`), so a
  // typed element whose type holds no quantity set adds next to no work.
  const sourceTypeId = store.source?.length
    ? store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByType, 'inverse')?.[0]
    : undefined;
  const inheritedQsets =
    sourceTypeId !== undefined
      ? typeOwnQuantitySets(store, sourceTypeId)
      : typeQuantitySetsFromTable(store, expressId);

  const { ordinary: ordinaryPsets, predefined: parserPredefined } = partitionPropertySets(
    inheritedPsets,
    projectSet(scales),
  );
  const qsets = inheritedQsets.map((qset) => quantitySetInfo(qset, scales));
  const ordinary = typeObjectSets(ordinaryPsets, qsets);
  // Read predefined records from source relationships first so they carry record
  // identity + schema kind, keeping ordinary/quantity sources ahead of predefined.
  const predefined = mergePredefinedSources(
    store,
    readInheritedPredefinedRecords(store, expressId, scales),
    parserPredefined,
  );
  return { ordinary, predefined };
}

/**
 * A type object's property sets and quantity sets as one list (#7542). Each
 * property set named like a quantity set on the same type gets every quantity
 * that individual property set lacks, while keeping any same-named property of
 * its own. Listed separately, the property set would fail a requirement on the
 * quantity set's items and the other way round, since IDS requires every set
 * matching the facet's `propertySet` to satisfy it. Merging per property set
 * (not shadowing across all same-named sets on the type) keeps quantities
 * available on a twin set that does not define that name itself. A quantity set
 * with no matching property set stays its own set, so two same-named quantity
 * sets stay two.
 */
function typeObjectSets(psets: PropertySetInfo[], qsets: PropertySetInfo[]): PropertySetInfo[] {
  if (qsets.length === 0) return psets.slice();

  const merged = psets.slice();
  const indicesByName = new Map<string, number[]>();
  for (let i = 0; i < merged.length; i++) {
    const bucket = indicesByName.get(merged[i].name);
    if (bucket) bucket.push(i);
    else indicesByName.set(merged[i].name, [i]);
  }

  for (const qset of qsets) {
    const indices = qset.name ? indicesByName.get(qset.name) : undefined;
    if (!indices) {
      merged.push(qset);
      continue;
    }
    for (const index of indices) {
      const own = merged[index];
      const ownNames = new Set(own.properties.map((p) => p.name));
      const additions = qset.properties.filter((p) => !ownNames.has(p.name));
      if (additions.length === 0) continue;
      merged[index] = { ...own, properties: [...own.properties, ...additions] };
    }
  }

  return merged;
}

/** Server-parsed stores (no `source`) only: the element's IfcTypeProduct, via
 *  IfcRelDefinesByType, whose sets the server materialises in the prebuilt
 *  tables under the type's own id (serverDataModel's TYPEHASPROPERTYSETS
 *  merge). Undefined for WASM stores, whose type sets the source-backed
 *  extractors already resolved, so the table fallbacks never run there. */
function serverTypeId(store: IfcDataStore, expressId: number): number | undefined {
  if (store.source && store.source.length > 0) return undefined;
  return store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByType, 'inverse')?.[0];
}

/** Type-inherited property sets for server-parsed stores (#1787): the prebuilt
 *  property table for the type id. [] for WASM stores. */
function typePropertySetsFromTable(
  store: IfcDataStore,
  expressId: number
): Array<{ name: string; properties: RawProp[] }> {
  const typeId = serverTypeId(store, expressId);
  if (typeId === undefined) return [];
  const psets = store.properties?.getForEntity?.(typeId);
  return psets ?? [];
}

/** Type-inherited quantity sets for server-parsed stores (#7542): the prebuilt
 *  quantity table for the type id. [] for WASM stores. */
function typeQuantitySetsFromTable(store: IfcDataStore, expressId: number): QuantitySetRecord[] {
  const typeId = serverTypeId(store, expressId);
  if (typeId === undefined) return [];
  return store.quantities?.getForEntity?.(typeId) ?? [];
}

/** A type object's own `HasPropertySets`, property and quantity sets
 *  (#7542), converted to SI like any other property set (#7395). Every entity
 *  without a set of its own reaches this, mostly geometry, so the quantity
 *  sets are read only for a type object (`isTypeObjectClass`) and without the
 *  memo below. The quantities go to `writtenWithoutUnit`, as every quantity
 *  does: see `collectAllPropertySets`. */
function typeEntityOwnSets(
  store: IfcDataStore,
  expressId: number,
  typeName: string | undefined,
  scales: EntityMeasureScales,
  writtenWithoutUnit: Set<object> | undefined
): PropertySetInfo[] {
  const isTypeObject = isTypeObjectClass(typeName);
  const { ordinary: ordinaryPsets, predefined: parserPredefined } = partitionPropertySets(
    extractTypeEntityOwnProperties(store, expressId, undefined, isTypeObject ? { includePredefined: false } : undefined),
    projectSet(scales),
  );
  if (!isTypeObject) {
    return projectSingleOwnerSources({ ordinary: ordinaryPsets, predefined: parserPredefined });
  }
  const qsets = typeEntityOwnQuantitySetInfos(store, expressId, scales);
  addEntries(qsets, writtenWithoutUnit);
  const ordinary = typeObjectSets(ordinaryPsets, qsets);
  const predefined = mergePredefinedSources(
    store,
    readTypeOwnPredefinedRecords(store, expressId, scales),
    parserPredefined,
  );
  return projectSingleOwnerSources({ ordinary, predefined });
}

const typeObjectByClass = new Map<string, boolean>();

/** Whether a class is an `IfcTypeObject`: the check
 *  `extractTypeEntityOwnQuantities` makes, kept per class name. */
export function isTypeObjectClass(typeName: string | undefined): boolean {
  if (!typeName) return false;
  let known = typeObjectByClass.get(typeName);
  if (known === undefined) {
    known = getInheritanceChainAcrossSchemas(typeName).includes('IfcTypeObject');
    typeObjectByClass.set(typeName, known);
  }
  return known;
}
