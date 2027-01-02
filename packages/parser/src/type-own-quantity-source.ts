/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { hasDanglingDefinedTarget, relatedQuantitySetIds } from './defined-set-order.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { EntityExtractor } from './entity-extractor.js';
import { readCurrentTypeQuantities } from './current-type-quantities.js';
import { effectiveMetadataRecord, entityTypeMutation, hasViewAttributeValue, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import type { IfcDataStore } from './columnar-parser.js';
import { strictRef } from './attribute-helpers.js';
import { missingMeasurements, sourceQuantityRead, type QuantityReadContext, MissingQuantityChild, type GroupReader, readQuantitySet, readQuantitySetRecord, type CollectedQuantity, type QuantityEntityReader } from './quantity-collect.js';
import { appendRelatedQuantitySets, ownedGroupReader, setIdentityKey } from './property-set-merge.js';
import type { TypeQuantityInfo } from './on-demand-extractors.js';
import { getInheritanceChain } from './ifc-schema.js';
import { resolveCurrentUnit } from './named-units.js';
import { MAX_RECORD_REFERENCES } from './project-unit-walk.js';
import { positionalMetadataValue } from './metadata-edit-value.js';
import { isDecodedTyped } from './decoded-step-kind.js';
import { propertyDefinitionRefsOfValue } from './property-definition-refs.js';
import { readOccurrenceQuantities } from './current-occurrence-quantities.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/**
 * Extract quantity sets (IfcElementQuantity) from a list of set IDs using the
 * entity index. The quantity counterpart of {@link extractPsetsFromIds}: it
 * skips anything that is not an IFCELEMENTQUANTITY (e.g. property sets that
 * share the HasPropertySets list on a type).
 */
export function extractQsetsFromIds(
    store: IfcDataStore,
    extractor: EntityExtractor,
    qsetIds: number[],
    onComplex?: GroupReader,
    context?: QuantityReadContext,
): Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }> {
    const result: Array<{ name: string; globalId?: string; quantities: Array<CollectedQuantity & { explicitUnitType?: string }> }> = [];

    for (const qsetId of qsetIds) {
        const qsetRef = getEntityRefFromStore(store, qsetId);
        if (!qsetRef) { context?.onMissingMember?.(qsetId); continue; }

        // Only extract IFCELEMENTQUANTITY entities (skip property sets etc.)
        if (qsetRef.type.toUpperCase() !== 'IFCELEMENTQUANTITY') continue;

        // A set that walks to zero quantities is dropped — see
        // {@link readQuantitySet}. Here that also stops an empty set from one
        // source suppressing a populated same-identity set from another, since
        // `extractTypeQuantitiesOnDemand` still dedups NAMED sets by
        // `(name, globalId)` identity (see {@link appendSetsFromSecondSource}).
        const qset = readQuantitySet(store, extractor, qsetRef, onComplex, context);
        if (qset) result.push(qset);
    }

    return result;
}

/**
 * Extract type-level quantities for a single entity ON-DEMAND.
 * Finds the element's type via IfcRelDefinesByType, then extracts element
 * quantities from:
 * 1. The type entity's HasPropertySets attribute (index 5 on IfcTypeObject) —
 *    an IfcPropertySetDefinition list that may include IfcElementQuantity.
 * 2. The onDemandQuantityMap for the type entity (IFC4 IfcRelDefinesByProperties
 *    with an IfcElementQuantity targeting the type).
 * Returns null when the element has no type or the type carries no quantities.
 * The quantity counterpart of {@link extractTypePropertiesOnDemand}.
 */
export function extractTypeQuantitiesOnDemand(
    store: IfcDataStore,
    entityId: number,
    view?: MetadataReadView,
): TypeQuantityInfo | null {
    return readTypeQuantitiesForElement(store, entityId, view).quantities;
}

/** Read type-level quantities for an element; `refused` reports a read that could not establish the type's quantities. */
export function readTypeQuantitiesForElement(
    store: IfcDataStore, entityId: number, view?: MetadataReadView,
): { quantities: TypeQuantityInfo | null; refused: boolean } {
    if (view && store.source?.length) {
        const result = readCurrentTypeQuantities(store, entityId, view);
        return { quantities: result.value, refused: result.status !== 'available' };
    }
    const typeId = store.relationships?.getRelated(entityId, RelationshipType.DefinesByType, 'inverse')[0];
    if (typeId === undefined) return { quantities: null, refused: false };
    let refused = false;
    try {
        const quantities = sourceTypeQuantities(store, typeId, () => { refused = true; });
        return { quantities, refused };
    } catch (error) {
        if (!(error instanceof MissingQuantityChild)) throw error;
        return { quantities: sourceTypeQuantities(store, typeId), refused: true };
    }
}

/** Canonical source quantity sets for a selected type object or a native writer's base (#7355).
 *  Pass `{ strict: false }` for filter/display reads that honour live entity deletions and
 *  positional edits without aborting on unrelated broken references (#15341). */
export function extractTypeEntityOwnQuantities(
    store: IfcDataStore,
    typeId: number,
    view?: MetadataReadView,
    options?: { strict?: boolean },
): Array<{ name: string; globalId?: string; quantities: Array<CollectedQuantity & { explicitUnitType?: string }> }> {
    if (view) {
        return options?.strict === false
            ? lenientCurrentTypeOwnQuantities(store, typeId, view)
            : currentTypeOwnQuantities(store, typeId, view);
    }
    return sourceTypeQuantities(store, typeId)?.quantities ?? [];
}

function lenientCurrentTypeOwnQuantities(store: IfcDataStore, typeId: number, view: MetadataReadView) {
    if (!store.source?.length) return [];
    const type = effectiveMetadataRecord(store, typeId, view);
    if (!type || !getInheritanceChain(type.type).includes('IfcTypeObject')) return [];
    const ownSetIds = hasViewAttributeValue(view, typeId, 5, 'HasPropertySets')
        ? (() => {
            const hasPropertySets = type.attributes[5];
            return hasPropertySets !== null && Array.isArray(hasPropertySets) && !isDecodedTyped(hasPropertySets)
                ? propertyDefinitionRefsOfValue(hasPropertySets, (member) => strictRef(member, true))
                : [];
        })()
        : (() => {
            const ref = getEntityRefFromStore(store, typeId);
            return ref ? new EntityExtractor(store.source).referencesInList(ref, 5).filter((id) => id > 0) : [];
        })();
    const liveIdsOf = (ids: readonly number[], seen: Set<number>): number[] => {
        const live: number[] = [];
        for (const id of ids) {
            if (seen.has(id) || view.isDeleted(id)) continue;
            seen.add(id);
            const created = viewNewEntity(view, id);
            const retype = entityTypeMutation(view, id);
            const liveType = (retype ?? created?.type ?? getEntityRefFromStore(store, id)?.type)?.toUpperCase();
            if (liveType === 'IFCELEMENTQUANTITY') live.push(id);
        }
        return live;
    };
    const seenIds = new Set<number>();
    const liveOwn = liveIdsOf(ownSetIds, seenIds);
    const liveRelated = liveIdsOf(relatedQuantitySetIds(store, typeId), seenIds);
    const liveAll = [...liveOwn, ...liveRelated];
    if (liveAll.length === 0) return [];
    const sets = readOccurrenceQuantities(store, liveAll, view, undefined, undefined, undefined, () => {});
    if (liveRelated.length === 0) return sets;
    const ownIds = new Set(liveOwn);
    const own: typeof sets = [];
    const related: typeof sets = [];
    for (const set of sets) {
        const setId = (set as { expressId?: number }).expressId;
        if (setId !== undefined && ownIds.has(setId)) own.push(set);
        else related.push(set);
    }
    const known = new Set(own.filter((set) => set.name || set.globalId).map(setIdentityKey));
    return [...own, ...related.filter((set) => {
        if (!set.name && !set.globalId) return true;
        const key = setIdentityKey(set);
        if (known.has(key)) return false;
        known.add(key);
        return true;
    })];
}

function sourceTypeQuantities(
    store: IfcDataStore, typeId: number, onMissingMember?: () => void,
): TypeQuantityInfo | null {
    const typeRef = getEntityRefFromStore(store, typeId);
    if (!store.source?.length) return null;
    if (!typeRef || !getInheritanceChain(typeRef.type).includes('IfcTypeObject')) {
        onMissingMember?.();
        return null;
    }
    const extractor = new EntityExtractor(store.source);
    const typeEntity = extractor.extractEntity(typeRef);
    const allQsets: Array<{ name: string; globalId?: string; quantities: CollectedQuantity[] }> = [];
    const seenQsetKeys = new Set<string>();
    const { ownedGroups, visitOwn } = ownedGroupReader(undefined, Boolean(onMissingMember));
    const ownSetIds = new Set<number>();
    const context = sourceQuantityRead(onMissingMember);

    // Source 1: HasPropertySets attribute on the type (index 5) — quantity sets
    // live alongside property sets in this IfcPropertySetDefinition list.
    if (!typeEntity) {
        onMissingMember?.();
    } else {
        const hasPropertySets = typeEntity.attributes?.[5];
        if (hasPropertySets !== null) {
            const rawRefs = extractor.referencesInList(typeRef, 5).filter((id) => id > 0);
            if (!Array.isArray(hasPropertySets) || isDecodedTyped(hasPropertySets) || rawRefs.length !== hasPropertySets.length) {
                onMissingMember?.();
            }
            for (const id of rawRefs) ownSetIds.add(id);
            if (ownSetIds.size > 0) {
                for (const qset of extractQsetsFromIds(store, extractor, [...ownSetIds], visitOwn, context)) {
                    seenQsetKeys.add(setIdentityKey(qset));
                    allQsets.push(qset);
                }
            }
        }
    }

    if (hasDanglingDefinedTarget(store, typeId)) onMissingMember?.();
    const typeQsetIds = relatedQuantitySetIds(store, typeId);
    if (typeQsetIds.length > 0) {
        appendRelatedQuantitySets(allQsets, ownSetIds, seenQsetKeys, typeQsetIds,
            (ids, visit, onIncompleteSet) => extractQsetsFromIds(store, extractor, ids, visit, { ...context, onIncompleteSet }),
            undefined, ownedGroups, onMissingMember);
    }

    const typeName = typeof typeEntity?.attributes[2] === 'string' ? typeEntity.attributes[2] : typeRef.type;
    return allQsets.length ? { typeName, typeId, quantities: allQsets } : null;
}

/** Native writer bases use canonical quantity decoding without losing opaque source atoms. */
function currentTypeOwnQuantities(store: IfcDataStore, typeId: number, view: MetadataReadView) {
    let reads = 0;
    const find: QuantityEntityReader = id => {
        const record = effectiveMetadataRecord(store, id, view);
        return record && { ...record, attributes: record.attributes.map(value => Array.isArray(value) ? value.map(positionalMetadataValue) : value), expressId: id };
    };
    const read: QuantityEntityReader = id => {
        if (++reads > 8192) throw new Error('Current type quantity entity reads exceed the limit');
        const record = effectiveMetadataRecord(store, id, view);
        if (!record) throw new Error(`Current type quantity dependency #${id} is unavailable`);
        if (record.attributes.some(value => Array.isArray(value) && value.length > MAX_RECORD_REFERENCES)) throw new Error('Current type quantity attribute references exceed the limit');
        return find(id);
    };
    const refs = (value: unknown, max: number, optional = false): number[] => {
        if (optional && value === null) return [];
        if (!Array.isArray(value) || isDecodedTyped(value) || value.length > max || (!optional && value.length === 0)
            || value.some(id => typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)) {
            throw new Error('Current type quantity references are unreadable or exceed the limit');
        }
        return value;
    };
    const type = read(typeId);
    if (!type || !getInheritanceChain(type.type).includes('IfcTypeObject')) throw new Error('Current quantity owner is not an available IfcTypeObject');
    const definitions = refs(type.attributes[5], 256, true);
    const extractor = new EntityExtractor(store.source);
    const units = new Map<number, ReturnType<typeof resolveCurrentUnit>>();
    // A unit that cannot be read leaves its quantity `explicitUnitUnresolved`. Each has a budget of its own, so the
    // number of units in the sets never decides whether one is read (#14672).
    const resolveUnit = (id: number) => {
        const known = units.get(id);
        if (known !== undefined) return known;
        const unit = resolveCurrentUnit(store, extractor, id, find, true);
        units.set(id, unit);
        return unit;
    };
    let references = 0;
    const result: Array<{ name: string; globalId?: string; quantities: Array<CollectedQuantity & { explicitUnitType?: string }> }> = [];
    for (const id of definitions) {
        const set = read(id);
        if (!set) throw new Error('Current type quantity definition is unavailable');
        if (set.type.toUpperCase() !== 'IFCELEMENTQUANTITY') {
            if (getInheritanceChain(set.type).includes('IfcPropertySetDefinition')) continue;
            throw new Error('Current type definition is not an IfcPropertySetDefinition');
        }
        const members = refs(set.attributes[5], 4096 - references); references += members.length;
        const unitTypes = new Map<string, string>();
        let onlyComplexMembers = true;
        for (const member of members) {
            const quantity = read(member);
            if (!quantity || !getInheritanceChain(quantity.type).includes('IfcPhysicalQuantity')) throw new Error('Current type physical quantity is unavailable');
            if (quantity.type.toUpperCase() !== 'IFCPHYSICALCOMPLEXQUANTITY') onlyComplexMembers = false;
            if (getInheritanceChain(quantity.type).includes('IfcPhysicalSimpleQuantity')) {
                const unit = quantity.attributes[2];
                const unitType = typeof unit === 'number' ? resolveUnit(unit)?.unitType : undefined;
                if (typeof quantity.attributes[0] === 'string' && unitType) unitTypes.set(quantity.attributes[0], unitType);
                const measure = quantity.attributes[3];
                if (measure !== null && (typeof measure !== 'number' || !Number.isFinite(measure))) throw new Error('Current type quantity measure is unreadable');
            }
        }
        const decoded = readQuantitySetRecord(store, extractor, set, read, resolveUnit);
        if (decoded) result.push(Object.defineProperty({ ...decoded, quantities: decoded.quantities.map(quantity => {
            const explicitUnitType = unitTypes.get(quantity.name);
            if (!explicitUnitType) return quantity;
            const withUnitType = { ...quantity, explicitUnitType };
            if (missingMeasurements.has(quantity) || Reflect.get(quantity, MISSING_MEASUREMENT_SYMBOL) === true) {
                missingMeasurements.add(withUnitType);
                Object.defineProperty(withUnitType, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
            }
            return withUnitType;
        }) }, 'expressId', { value: id }));
        else if (onlyComplexMembers) {
            // Preserve the native definition identity for the first scalar edit.
            // Opaque members have no numeric projection but are retained by the writer.
            const name = set.attributes[2], globalId = set.attributes[0];
            if (typeof name !== 'string' || !name) continue;
            // The writer validates identity only when this definition is affected;
            // unrelated opaque definitions keep their original native graph.
            result.push(Object.defineProperty({ name, ...(typeof globalId === 'string' && globalId ? { globalId } : {}), quantities: [] }, 'expressId', { value: id }));
        }
    }
    return result;
}
