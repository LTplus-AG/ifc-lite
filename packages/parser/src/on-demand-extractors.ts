/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand extraction functions for classifications, materials, documents,
 * georeferencing, relationships, and type properties.
 *
 * These functions parse data lazily from the IFC source buffer when accessed,
 * rather than pre-building all data upfront during initial parse.
 */

import { isTypeObjectEntity, readPropertySets, readTypeProperties, typeOwnPropertySetIds, typeRelatedPropertyIds } from './current-property-sets.js';
import { propertyRecord, propertyReference } from './current-property-record.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { EntityExtractor, type IfcEntity } from './entity-extractor.js';
import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { CollectedQuantity } from './quantity-collect.js';
import { PREDEFINED_PROPERTY_SET_CLASSES, extractedPredefinedSet } from './predefined-property-set.js';
import { appendSetsFromSecondSource, setIdentityKey } from './property-set-merge.js';
import type { GeoreferenceInfo } from './georef-extractor.js';
export type { EntityRelationships } from './exact-relationship-edges.js';
export { extractExactRelatedIds } from './exact-relationship-edges.js';

// Re-export classification and material resolvers
export { extractClassificationsOnDemand, extractClassificationSystemsOnDemand } from './classification-resolver.js';
export type { ClassificationInfo, ClassificationSystemNames } from './classification-resolver.js';

export { extractMaterialsOnDemand, extractAllMaterialsOnDemand } from './material-resolver.js';
export type { MaterialInfo, MaterialLayerInfo, MaterialProfileInfo, MaterialConstituentInfo } from './material-resolver.js';

export {
    resolveMaterialDefId,
    resolveAllMaterialDefIds,
    collectMaterialLeaves,
    buildMaterialUsageIndex,
    getMaterialDisplay,
} from './material-resolver.js';
export type { MaterialLeaf, MaterialUsage } from './material-resolver.js';

// ============================================================================
// Remaining Interfaces
// ============================================================================

/**
 * Result of type-level property extraction.
 */
export interface TypePropertyInfo {
    typeName: string;
    typeId: number;
    properties: Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }>;
}

/**
 * Result of type-level quantity extraction (IfcElementQuantity sets on the
 * element's IfcTypeProduct, e.g. Qto_WallBaseQuantities defined once on
 * IfcWallType). Mirrors {@link TypePropertyInfo} for quantities.
 */
export interface TypeQuantityInfo {
    typeName: string;
    typeId: number;
    quantities: Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }>;
}

export { extractDocumentsOnDemand, type DocumentInfo } from './document-resolver.js';

export type { GeoreferenceInfo as GeorefInfo };

// ============================================================================
// Property Value Parsing Helpers
// ============================================================================
//
// Moved to ./property-value-parser.ts to stay under the module-size budget;
// re-exported here so every existing import of this module keeps resolving.

export {
    parsePropertyValue,
    extractNumericValue,
    resolveComplexPropertyValue,
    parsePropertyValueWithComplex,
} from './property-value-parser.js';
import { copyParsedExtras, parsePropertyValueWithComplex, type ExtractedProperty } from './property-value-parser.js';
import { ComplexPropertyBudget } from './property-complex-value.js';
import { resolvePropertyUnit } from './property-unit.js';
import { complexPropertyListingValue } from './complex-property-store.js';
// ============================================================================
// Property Set Extraction Helpers
// ============================================================================

/** The row of set `psetId`'s member at `index` (record `propEntity`), listed under `name`. */
function propertyRow(
    store: IfcDataStore,
    extractor: EntityExtractor,
    psetId: number,
    index: number,
    propEntity: IfcEntity,
    name: string,
    view?: MetadataReadView,
    complexBudget?: ComplexPropertyBudget,
): ExtractedProperty {
    // A complex property is resolved once per store, against the
    // model's budget, and shared by every entity listing its set (#7675).
    const parsed = !view && propEntity.type.toUpperCase() === 'IFCCOMPLEXPROPERTY'
        ? complexPropertyListingValue(store, extractor, psetId, index)
        : parsePropertyValueWithComplex(store, extractor, propEntity, complexBudget, view);
    const entry: ExtractedProperty = { name, type: parsed.type, value: parsed.value };
    // Preserve record identity for moves without adding a column to serialized property rows.
    Object.defineProperty(entry, 'expressId', { value: propEntity.expressId });
    copyParsedExtras(entry, parsed);
    const unit = resolvePropertyUnit(store, extractor, propEntity.type, propEntity.attributes || [], parsed.dataType, view);
    if (unit) entry.unit = unit.symbol;
    if (unit?.siScale !== undefined) entry.unitSiScale = unit.siScale;
    if (unit?.siOffset !== undefined) entry.unitSiOffset = unit.siOffset;
    return entry;
}

/**
 * The rows of a property set's members from records the caller already holds
 * (#12585): each record is one member as the caller reads it, edits included,
 * and its row is the one `extractPsetsFromIds` reads for such a record, listed
 * under its Name. A complex member's parts come from set `psetId`'s source
 * listing where the source set lists it there, or from `view` (sharing the
 * caller's model-scoped `complexBudget` when supplied) when either the set or
 * member was overlay-created, else the budget marker.
 */
export function extractPsetMemberRows(
    store: IfcDataStore,
    extractor: EntityExtractor,
    psetId: number,
    records: readonly IfcEntity[],
    view?: MetadataReadView,
    complexBudget?: ComplexPropertyBudget,
): ExtractedProperty[] {
    const pset = propertyRecord(store, psetId, undefined, extractor);
    const items = pset?.type.toUpperCase() === 'IFCPROPERTYSET' && Array.isArray(pset.attributes?.[4]) ? pset.attributes[4] : [];
    const firstIndex = new Map<number, number>();
    for (let i = 0; i < items.length; i++) {
        const ref = propertyReference(items[i]);
        if (ref !== null && !firstIndex.has(ref)) firstIndex.set(ref, i);
    }
    const setIsCreated = Boolean(view?.getNewEntity?.(psetId));
    let budget = complexBudget;
    return records.map((record) => {
        const index = firstIndex.get(record.expressId) ?? -1;
        const useView = index < 0 && view !== undefined && (setIsCreated || Boolean(view.getNewEntity?.(record.expressId)));
        if (useView && record.type.toUpperCase() === 'IFCCOMPLEXPROPERTY') {
            budget ??= ComplexPropertyBudget.forInput(store.source?.length ?? 0);
        }
        return propertyRow(
            store,
            extractor,
            psetId,
            index,
            record,
            String(record.attributes?.[0] ?? ''),
            useView ? view : undefined,
            useView ? budget : undefined,
        );
    });
}

/** Extract property sets from IDs, shared by instance- and type-level extraction. An ordinary set whose name `asked` refuses is left out before its members are read. */
export function extractPsetsFromIds(
    store: IfcDataStore,
    extractor: EntityExtractor,
    psetIds: number[], view?: MetadataReadView,
    includePredefined = true, asked?: (setName: string) => boolean,
): Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> {
    const result: Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> = [];

    for (const psetId of psetIds) {
        let psetEntity: IfcEntity | null;
        if (view) {
            psetEntity = propertyRecord(store, psetId, view, extractor);
        } else {
            // Reuse the source reference for decoding after the class check (#15360).
            const ref = getEntityRefFromStore(store, psetId);
            if (!ref || !store.source.length) continue;
            const refClass = ref.type.toUpperCase();
            if (refClass !== 'IFCPROPERTYSET' && (!includePredefined || !PREDEFINED_PROPERTY_SET_CLASSES.has(refClass))) {
                continue;
            }
            psetEntity = extractor.extractEntity(ref);
        }
        const psetClass = psetEntity?.type.toUpperCase();
        if (includePredefined && psetClass && PREDEFINED_PROPERTY_SET_CLASSES.has(psetClass)) {
            const predefined = extractedPredefinedSet(store, psetId, psetClass, psetEntity?.attributes);
            if (predefined) result.push(predefined);
            continue;
        }
        if (psetClass !== 'IFCPROPERTYSET' || !psetEntity) continue;
        const psetAttrs = psetEntity.attributes || [];
        const psetGlobalId = typeof psetAttrs[0] === 'string' ? psetAttrs[0] : undefined;
        const psetName = typeof psetAttrs[2] === 'string' ? psetAttrs[2] : ''; // not `PropertySet #<id>` (#3530)
        if (asked && !asked(psetName)) continue;
        const hasProperties = psetAttrs[4];

        const properties: Array<ExtractedProperty> = [];

        if (Array.isArray(hasProperties)) {
            for (let index = 0; index < hasProperties.length; index++) {
                const propRef = propertyReference(hasProperties[index]);
                if (propRef === null) continue;
                const propEntity = propertyRecord(store, propRef, view, extractor);
                if (!propEntity) continue;
                const propName = typeof propEntity.attributes?.[0] === 'string' ? propEntity.attributes[0] : '';
                if (propName) properties.push(propertyRow(store, extractor, psetId, index, propEntity, propName, view));
            }
        }

        // Only surface sets that actually carry properties. An empty, named set
        // contributes nothing and — because extractTypePropertiesOnDemand dedups
        // by (name, globalId) identity — an empty set from one source could
        // otherwise suppress a populated same-identity set from another
        // (symmetric with extractQsetsFromIds).
        if (properties.length > 0) {
            // Keep native identity across Name and GlobalId edits without changing the wire shape.
            result.push(Object.defineProperty({ name: psetName, globalId: psetGlobalId, properties }, 'expressId', { value: psetId }));
        }
    }

    return result;
}

// ============================================================================
// Type Property Extraction
// ============================================================================

/**
 * Extract type-level properties for a single entity ON-DEMAND.
 * Finds the element's type via IfcRelDefinesByType, then extracts property sets from:
 * 1. The type entity's HasPropertySets attribute (IFC2X3/IFC4: index 5 on IfcTypeObject)
 * 2. The onDemandPropertyMap for the type entity (IFC4 IFCRELDEFINESBYPROPERTIES → type)
 * Returns null when no type can be resolved. A type that owns no
 * property sets still returns its name and id with an empty `properties` list.
 */
export function extractTypePropertiesOnDemand(
    store: IfcDataStore,
    entityId: number, view?: MetadataReadView,
    options?: { includePredefined?: boolean },
): TypePropertyInfo | null {
    const includePredefined = options?.includePredefined !== false;
    if (view) {
        const info = readTypeProperties(store, entityId, view);
        if (!info || includePredefined) return info;
        return { ...info, properties: info.properties.filter((s) => !s.predefined) };
    }
    if (!store.relationships) return null;

    // Find type entity via DefinesByType relationship (inverse: element → type)
    const typeIds = store.relationships.getRelated(entityId, RelationshipType.DefinesByType, 'inverse');
    if (typeIds.length === 0) return null;

    const typeId = typeIds[0]; // An element typically has one type
    // @raw-entity-enumeration-ok typeIds came from this selected entity's relationship lookup
    const typeRef = store.entityIndex.byId.get(typeId);
    if (!typeRef) return null;

    if (!store.source?.length) return null;

    const extractor = new EntityExtractor(store.source);

    // Get type name from entity
    const typeEntity = extractor.extractEntity(typeRef);
    const typeName = typeEntity && typeof typeEntity.attributes?.[2] === 'string'
        ? typeEntity.attributes[2]
        : typeRef.type;

    const allPsets: Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> = [];
    const seenPsetKeys = new Set<string>();
    const ownPsetIds = new Set<number>();

    // Source 1: HasPropertySets attribute on the type entity (index 5 for IfcTypeObject subtypes)
    // Works for both IFC2X3 and IFC4; reads raw STEP references so quoted strings and typed payloads are rejected (#15341).
    if (typeEntity) {
        for (const id of typeOwnPropertySetIds(extractor, typeRef)) ownPsetIds.add(id);
        if (ownPsetIds.size > 0) {
            for (const pset of extractPsetsFromIds(store, extractor, [...ownPsetIds], undefined, includePredefined)) {
                seenPsetKeys.add(setIdentityKey(pset));
                allPsets.push(pset);
            }
        }
    }

    // Source 2: IfcRelDefinesByProperties -> type (ordinary via onDemandPropertyMap + predefined via relationships)
    const typePsetIds = typeRelatedPropertyIds(store, typeId);
    if (typePsetIds.length > 0) {
        appendSetsFromSecondSource(allPsets, ownPsetIds, seenPsetKeys, typePsetIds,
            (ids) => extractPsetsFromIds(store, extractor, ids, undefined, includePredefined));
    }

    // A relationship can name a non-type. Keep returning that target's sets
    // when it has any, matching the previous source read; only the new empty
    // answer is limited to a real IfcTypeObject.
    if (allPsets.length === 0 && !isTypeObjectEntity(store, typeId)) return null;

    return {
        typeName,
        typeId,
        properties: allPsets,
    };
}


/**
 * Extract properties from a type entity's own HasPropertySets attribute.
 * Used when the type entity itself is selected (e.g., via "By Type" tree).
 * Returns the type's own property sets from attribute index 5 + any via IfcRelDefinesByProperties.
 */
export function extractTypeEntityOwnProperties(
    store: IfcDataStore,
    typeEntityId: number, view?: MetadataReadView,
    options?: { includePredefined?: boolean },
): Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> {
    const includePredefined = options?.includePredefined !== false;
    if (view) {
        const sets = readPropertySets(store, typeEntityId, view);
        return includePredefined ? sets : sets.filter((s) => !s.predefined);
    }
    return extractSourceTypeProperties(store, typeEntityId, includePredefined);
}

/** Source half shared with viewless reads that can skip unrequested sets before decoding. */
export function extractSourceTypeProperties(
    store: IfcDataStore, typeEntityId: number, includePredefined: boolean, asked?: (setName: string) => boolean,
): TypePropertyInfo['properties'] {
    // @raw-entity-enumeration-ok the caller selected this one source type entity by id
    const ref = store.entityIndex.byId.get(typeEntityId);
    if (!ref || !store.source?.length) return [];

    const extractor = new EntityExtractor(store.source);
    const typeEntity = extractor.extractEntity(ref);
    if (!typeEntity) return [];

    const allPsets: Array<{ name: string; globalId?: string; properties: Array<ExtractedProperty>; predefined?: true }> = [];
    const seenPsetKeys = new Set<string>();
    const ownPsetIds = new Set<number>();

    // Source 1: HasPropertySets attribute (index 5 for IfcTypeObject subtypes), reading raw STEP references (#15341).
    for (const id of typeOwnPropertySetIds(extractor, ref)) ownPsetIds.add(id);
    if (ownPsetIds.size > 0) {
        for (const pset of extractPsetsFromIds(store, extractor, [...ownPsetIds], undefined, includePredefined, asked)) {
            seenPsetKeys.add(setIdentityKey(pset));
            allPsets.push(pset);
        }
    }

    // Source 2: IfcRelDefinesByProperties -> type (ordinary via onDemandPropertyMap + predefined via relationships)
    const typePsetIds = typeRelatedPropertyIds(store, typeEntityId);
    if (typePsetIds.length > 0) {
        appendSetsFromSecondSource(allPsets, ownPsetIds, seenPsetKeys, typePsetIds,
            (ids) => extractPsetsFromIds(store, extractor, ids, undefined, includePredefined, asked));
    }

    return allPsets;
}

// ============================================================================
// Type Quantity Extraction
// ============================================================================

export { extractQsetsFromIds, extractTypeQuantitiesOnDemand, extractTypeEntityOwnQuantities } from './type-own-quantity-source.js';

// ============================================================================
// Relationship Extraction
// ============================================================================

// Moved to ./on-demand-relationships.ts to stay under the module-size budget;
// re-exported here so every existing import of this module keeps resolving.
export { extractRelationshipsOnDemand, extractGroupMembersOnDemand, type GroupMember } from './on-demand-relationships.js';

export { extractGroupAssignmentFactorOnDemand } from './group-assignment-factor.js'; // moved out

// ============================================================================
// On-Demand Georeferencing Extraction
// ============================================================================

// The per-store memo now lives in ./on-demand-cache.ts (import it there for
// any new extract*OnDemand) and the georeferencing extractor in
// ./on-demand-georeferencing.ts, re-exported here so every existing import
// of this module keeps resolving.
export { extractGeoreferencingOnDemand } from './on-demand-georeferencing.js';

// Material property sets are isolated here because their reverse index is a
// separate concern from the other on-demand entity extractors.
export { extractMaterialPropertiesOnDemand, extractMaterialPropertiesForMaterialId } from './material-properties-extractor.js';
export type { MaterialPropertiesView, MaterialPsetGroup } from './material-properties-extractor.js';
