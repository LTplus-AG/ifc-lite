/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { liveProjectIds } from './current-project-units.js';
import { QuantityType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { hasDanglingDefinedTarget } from './defined-set-order.js';
import { EntityExtractor } from './entity-extractor.js';
import { effectiveMetadataRecord, hasViewAttributeValue, retypedSourceType, type MetadataReadView } from './effective-metadata-record.js';
import { getInheritanceChain, getAttributeNamesForSchema, getAttributeTypeForSchema } from './ifc-schema.js';
import { CurrentQuantityRefusal, refIds, resolveCurrentTypeRelationships, type CurrentTypeRelationships } from './current-type-relationships.js';
import { QUANTITY_TYPE_MAP } from './columnar-parser-indexes.js';
import { resolveUnitByRef, measureUnit, type UnitEntityReader } from './project-units.js';
import { MAX_QUANTITY_REFERENCES, readQuantitySetRecord, type CollectedQuantity, type ComplexSource, type ComplexVisitor, type GroupReader, type QuantityEntityReader } from './quantity-collect.js';
import { applyQuantityEdit, createQuantityJournalIndex, deletedQuantitySets, journalRows, type QuantityJournalView } from './quantity-journal-match.js';
import { appendRelatedQuantitySets, ownedGroupReader, setIdentityKey } from './property-set-merge.js';
import type { TypeQuantityInfo } from './on-demand-extractors.js';
import { findSourceProjectLengthUnit, normalizeMapUnitName } from './source-project-length-unit.js';


export const MAX_TYPE_DEFINITIONS = 256;
const MAX_UNIT_READS = 512;
const TOP_LEVEL_MEMBER_REFUSAL = 'Native type quantity references are unreadable';
const COMPLEX_CHILD_REFUSAL = 'Native complex quantity children are unreadable';

export interface CurrentTypeQuantityResult {
    status: 'available' | 'unavailable';
    reason: string | null;
    value: TypeQuantityInfo | null;
}
const available = (value: TypeQuantityInfo | null): CurrentTypeQuantityResult => ({ status: 'available', reason: null, value });
const unavailable = (reason: string): CurrentTypeQuantityResult => ({ status: 'unavailable', reason, value: null });

interface CurrentInventory {
    revision: number;
    source: IfcDataStore['source'];
    relationships: CurrentTypeRelationships;
    /** Flat reads keep the #7353 contract: a complex member is unsupported. */
    quantities: Map<number, CurrentTypeQuantityResult>;
    /** Flat reads that admit complex members without visiting complex children. */
    admitted: Map<number, CurrentTypeQuantityResult>;
    /** Flat admitted fallback without complex child checks, cached per refusal. */
    flatAdmitted: Map<number, CurrentTypeQuantityResult>;
    /** Reads that visit complex groups admit them. complexRefusal marks a refused
     * visiting read whose simple members, kept as result, may still stand. */
    visited: Map<number, { result: CurrentTypeQuantityResult; groups?: Parameters<ComplexVisitor>[]; complexRefusal?: string }>;
}
const inventories = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, CurrentInventory>>();

/** A model-wide refusal holds for the revision, so an element-by-element walk does not re-derive it. */
function relationshipsOrRefusal(store: IfcDataStore, view: MetadataReadView): CurrentTypeRelationships {
    try {
        return resolveCurrentTypeRelationships(store, view);
    } catch (error) {
        if (!(error instanceof CurrentQuantityRefusal)) throw error;
        const refuse = () => { throw error; };
        return { typesOf: refuse, definitionsOf: refuse };
    }
}

function inventory(store: IfcDataStore, view: MetadataReadView): CurrentInventory {
    let views = inventories.get(store);
    if (!views) { views = new WeakMap(); inventories.set(store, views); }
    const revision = view.getMutationRevision();
    const old = views.get(view);
    if (old?.revision === revision && old.source === store.source) return old;
    const result: CurrentInventory = { revision, source: store.source, relationships: relationshipsOrRefusal(store, view), quantities: new Map(), admitted: new Map(), flatAdmitted: new Map(), visited: new Map() };
    views.set(view, result);
    return result;
}

/** Current native reads distinguish verified empty facts from unavailable coverage (#7353). */
export function readCurrentTypeQuantities(store: IfcDataStore, entityId: number, view: MetadataReadView): CurrentTypeQuantityResult {
    return readCurrentSafely(store, entityId, view);
}

function readCurrentSafely(store: IfcDataStore, entityId: number, view: MetadataReadView, onComplex?: ComplexVisitor, admitComplex = false) {
    try {
        return refusalOf(() => readCurrent(store, entityId, view, onComplex, admitComplex));
    } catch (error) {
        console.warn('[type quantities] Native current quantity read failed', error);
        return unavailable('Native current type quantities are unreadable');
    }
}

/** Whether the entity has a type in the current view. A refused relationship read counts as typed, so no caller substitutes another type for it. */
export function hasCurrentType(store: IfcDataStore, entityId: number, view: MetadataReadView): boolean {
    try {
        return inventory(store, view).relationships.typesOf(entityId).length > 0;
    } catch (error) {
        if (error instanceof CurrentQuantityRefusal) return true;
        throw error;
    }
}

/** The occurrence reader uses saved ids. A live quantity set on only one side
 * of the current relationship inventory makes that answer incomplete. `ids` are the
 * entity and the saved base it reads through (the same id unless it is an alias). */
export function quantitySetInventoryDiffers(store: IfcDataStore, ids: readonly number[], view: MetadataReadView, listed: readonly number[], resolved?: CurrentTypeRelationships): boolean {
    let current: readonly number[];
    try {
        const relationships = resolved ?? inventory(store, view).relationships;
        current = [...new Set(ids.flatMap(id => relationships.definitionsOf(id)))];
    } catch (error) {
        if (error instanceof CurrentQuantityRefusal) return true;
        throw error;
    }
    const saved = new Set(listed);
    const attached = new Set(current);
    const isQuantityOrUnreadable = (id: number) => {
        if (view.isDeleted(id)) return false;
        const record = effectiveMetadataRecord(store, id, view);
        if (record) return record.type.toUpperCase() === 'IFCELEMENTQUANTITY';
        const type = retypedSourceType(store, id, view);
        return !type || type.toUpperCase() === 'IFCELEMENTQUANTITY';
    };
    return current.some(id => !saved.has(id) && isQuantityOrUnreadable(id))
        || listed.some(id => !attached.has(id) && isQuantityOrUnreadable(id));
}

/** Admits complex members without the #7353 flat refusal. With `onComplex`, visits
 * complex children and marks status unavailable if either read was refused (keeping a
 * flat read that stood on its own); without `onComplex`, skips decoding complex children
 * while validating group headers and child refs so completeness matches the visitor path. */
export function readCurrentTypeQuantitiesVisiting(store: IfcDataStore, entityId: number, view: MetadataReadView, onComplex?: ComplexVisitor): CurrentTypeQuantityResult {
    return readCurrentSafely(store, entityId, view, onComplex, true);
}

function refusalOf(read: () => CurrentTypeQuantityResult): CurrentTypeQuantityResult {
    try {
        return read();
    } catch (error) {
        if (!(error instanceof CurrentQuantityRefusal)) throw error;
        return unavailable(error.message);
    }
}

function readCurrent(store: IfcDataStore, entityId: number, view: MetadataReadView, onComplex: ComplexVisitor | undefined, admitComplex: boolean): CurrentTypeQuantityResult {
    if (view.isDeleted(entityId)) return available(null);
    const current = inventory(store, view);
    const typeId = current.relationships.typesOf(entityId)[0];
    if (typeId === undefined) return available(null);
    // Each answer, refusal included, holds for the revision.
    const flat = () => {
        let result = current.quantities.get(typeId);
        if (!result) current.quantities.set(typeId, result = refusalOf(() => readTypeQuantities(store, typeId, view, current)));
        return result;
    };
    if (!admitComplex) return flat();
    const flatAdmitted = () => {
        let result = current.flatAdmitted.get(typeId);
        if (!result) current.flatAdmitted.set(typeId, result = refusalOf(() => readTypeQuantities(store, typeId, view, current, undefined, true)));
        return result;
    };
    const admitted = () => {
        let result = current.admitted.get(typeId);
        if (!result) {
            let incompleteReason: string | undefined;
            const read = refusalOf(() => readTypeQuantities(store, typeId, view, current,
                undefined, true, reason => { incompleteReason ??= reason; }));
            result = read.status === 'available'
                ? (incompleteReason ? { ...read, status: 'unavailable', reason: incompleteReason } : read)
                : { ...flatAdmitted(), status: 'unavailable', reason: read.reason ?? 'Native complex type quantities are unavailable' };
            current.admitted.set(typeId, result);
        }
        return result;
    };
    if (!onComplex) return admitted();
    let entry = current.visited.get(typeId);
    if (!entry) {
        const groups: Parameters<ComplexVisitor>[] = [];
        let incompleteReason: string | undefined;
        const result = refusalOf(() => readTypeQuantities(store, typeId, view, current,
            (...args) => groups.push(args), true, reason => { incompleteReason ??= reason; }));
        // Complex children add reads and limits of their own. Their refusal must not
        // take away the simple members, read here without them.
        entry = result.status === 'available'
            ? { result, groups, complexRefusal: incompleteReason }
            : {
                result: flatAdmitted(),
                complexRefusal: result.reason ?? 'Native complex type quantities are unavailable',
            };
        current.visited.set(typeId, entry);
    }
    for (const group of entry.groups ?? []) onComplex(...group);
    return entry.complexRefusal ? { ...entry.result, status: 'unavailable', reason: entry.complexRefusal } : entry.result;
}

// Only native reads have a revision-cached record lookup and tombstones.
// A missing live child must refuse the visit so the caller can retry flat.
export function nativeChildRefs(
    store: IfcDataStore, view: MetadataReadView, refs: unknown[], remaining: number, allowTokens = false,
): number[] {
    const ids = refIds(refs, remaining, false, undefined, allowTokens);
    for (const id of ids) {
        if (!view.isDeleted(id) && !effectiveMetadataRecord(store, id, view)) {
            throw new CurrentQuantityRefusal('Native complex quantity child is unreadable');
        }
    }
    return ids;
}

/** admitComplex skips complex members instead of refusing them; the public flat read keeps the #7353 refusal. */
function readTypeQuantities(store: IfcDataStore, typeId: number, view: MetadataReadView, current: CurrentInventory,
    onComplex?: ComplexVisitor, admitComplex = onComplex !== undefined, onIncomplete?: (reason: string) => void): CurrentTypeQuantityResult {
    const onMissingMember = onIncomplete ? (reason?: string) => onIncomplete(reason ?? COMPLEX_CHILD_REFUSAL) : undefined;
    const type = effectiveMetadataRecord(store, typeId, view);
    if (!type || !getInheritanceChain(type.type).includes('IfcTypeObject')) return unavailable('Native assigned type is unavailable or unsupported');
    const extractor = new EntityExtractor(store.source);
    const readEntity: QuantityEntityReader = (id) => {
        const record = effectiveMetadataRecord(store, id, view);
        return record ? { ...record, expressId: id } : null;
    };
    let unitReads = 0;
    const readUnitEntity: UnitEntityReader = id => {
        if (++unitReads > MAX_UNIT_READS) throw new CurrentQuantityRefusal('Native quantity unit dependencies exceed the read limit');
        const record = readEntity(id);
        if (!record) throw new CurrentQuantityRefusal('Native quantity unit dependency is unreadable');
        return record;
    };
    const units = new Map<number, ReturnType<typeof resolveUnitByRef>>();
    const resolveCurrentUnit = (id: number) => {
        if (units.has(id)) return units.get(id)!;
        const unit = resolveUnitByRef(extractor, store.entityIndex, id, readUnitEntity);
        if (!unit || !Number.isFinite(unit.resolved.siScale) || unit.resolved.siScale <= 0) throw new CurrentQuantityRefusal('Native quantity unit is unresolved or unsupported');
        units.set(id, unit);
        return unit;
    };
    const definitions = refIds(type.attributes[type.names.indexOf('HasPropertySets')], MAX_TYPE_DEFINITIONS, false,
        admitComplex ? () => { onIncomplete?.('Native type quantity definition references are unreadable'); } : undefined);
    const relatedDefinitions = current.relationships.definitionsOf(typeId);
    if (hasDanglingDefinedTarget(store, typeId, view)) {
        if (!admitComplex) return unavailable('Native type quantity definition is unreadable');
        onIncomplete?.('Native type quantity definition is unreadable');
    }
    if (definitions.length + relatedDefinitions.length > MAX_TYPE_DEFINITIONS) return unavailable('Native type quantity definitions exceed the read limit');
    const ownSetIds = new Set(definitions);
    const explicitUnitTypes = new WeakMap<CollectedQuantity, string>();
    let quantityReferences = 0;
    const charge = (refs: unknown[]) => {
        quantityReferences += refs.length;
        if (quantityReferences > MAX_QUANTITY_REFERENCES) throw new CurrentQuantityRefusal('Native type quantity references exceed the read limit');
    };
    const allowChildTokens = (groupId: number) => hasViewAttributeValue(view, groupId, 2, 'HasQuantities');
    const childRefs = (refs: unknown[], groupId?: number) => {
        const ids = nativeChildRefs(store, view, refs, MAX_QUANTITY_REFERENCES - quantityReferences,
            groupId !== undefined && allowChildTokens(groupId));
        charge(ids);
        return ids;
    };
    const journal = view as QuantityJournalView;
    const rows = journalRows(journal, typeId);
    const names = new Set(rows.filter(row => row.entityId === typeId &&
        ['CREATE_QUANTITY', 'UPDATE_QUANTITY', 'DELETE_QUANTITY', 'DELETE_QUANTITY_SET'].includes(row.type) &&
        typeof row.psetName === 'string' && (journal.getQuantityMutation === undefined
            || journal.isQuantitySetDeleted?.(typeId, row.psetName)
            || (typeof row.propName === 'string' && journal.getQuantityMutation(typeId, row.psetName, row.propName))))
        .map(row => row.psetName).filter((name): name is string => typeof name === 'string'));
    // A journal-deleted set keeps its native record; its complex groups must not reach the caller.
    const deletedSets = deletedQuantitySets(journal, typeId, rows);
    const keys = new Set<string>();
    const emptyRelated = new Map<string, { name: string; globalId: string; quantities: [] }>();
    const readSets = (ids: number[], visit?: GroupReader, onIncompleteSet?: (source: ComplexSource, reason?: string) => void) => ids.flatMap(id => {
        if (view.isDeleted(id)) return [];
        const record = readEntity(id);
        if (!record) {
            if (!admitComplex) throw new CurrentQuantityRefusal('Native type quantity definition is unreadable');
            if (onIncompleteSet) onIncompleteSet({ setId: id, name: '' }, 'Native type quantity definition is unreadable');
            else onIncomplete?.('Native type quantity definition is unreadable');
            return [];
        }
        if (record.type.toUpperCase() !== 'IFCELEMENTQUANTITY') {
            if (getInheritanceChain(record.type).includes('IfcPropertySetDefinition')) return [];
            throw new CurrentQuantityRefusal('Native type quantity definition is unsupported');
        }
        // Admission concerns the native definition, including sets with no numeric
        // projection (complex-only quantities). An edited set still needs identity.
        if (journal.getQuantitiesForEntity && typeof record.attributes[2] === 'string'
            && names.has(record.attributes[2]) && !record.attributes[0]) {
            throw new CurrentQuantityRefusal('Native quantity definition identity is missing');
        }
        let hadInvalid = false;
        const refs = refIds(record.attributes[5], MAX_QUANTITY_REFERENCES - quantityReferences, true,
            admitComplex ? () => { hadInvalid = true; } : undefined);
        charge(Array.isArray(record.attributes[5]) ? record.attributes[5] : refs);
        for (const ref of refs) {
            if (view.isDeleted(ref)) continue;
            const quantity = readEntity(ref);
            // Complex groups have HasQuantities in the simple quantity's Unit slot.
            if (admitComplex && quantity?.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY') continue;
            if (!quantity || QUANTITY_TYPE_MAP[quantity.type.toUpperCase()] === undefined) throw new CurrentQuantityRefusal('Native type quantity class is unavailable or unsupported');
            const unit = quantity.attributes[2];
            if (unit !== null && (typeof unit !== 'number' || !Number.isSafeInteger(unit) || unit <= 0)) throw new CurrentQuantityRefusal('Native quantity unit reference is unreadable');
            if (typeof quantity.attributes[0] !== 'string' || !quantity.attributes[0]) throw new CurrentQuantityRefusal('Native type quantity name is unavailable');
            if (typeof quantity.attributes[3] !== 'number' || !Number.isFinite(quantity.attributes[3])
                || (quantity.attributes[3] < 0 && QUANTITY_TYPE_MAP[quantity.type.toUpperCase()] !== QuantityType.Number)) throw new CurrentQuantityRefusal('Native type quantity value is unavailable');
        }
        // The collector consumes parsed numeric reference lists; normalize only
        // this already validated schema slot, without changing native metadata.
        const attributes = [...record.attributes];
        attributes[5] = refs.filter(ref => !view.isDeleted(ref));
        const deleted = typeof record.attributes[2] === 'string' && deletedSets.has(record.attributes[2]);
        if (hadInvalid && !deleted) {
            const source = { setId: id, name: typeof attributes[2] === 'string' ? attributes[2] : '', globalId: typeof attributes[0] === 'string' ? attributes[0] : undefined };
            if (onIncompleteSet) onIncompleteSet(source, TOP_LEVEL_MEMBER_REFUSAL); else onIncomplete?.(TOP_LEVEL_MEMBER_REFUSAL);
        }
        const onMissing = onMissingMember && ((missingId?: number, reason?: string) => {
            if (missingId === undefined || !view.isDeleted(missingId)) onMissingMember(reason);
        });
        const set = readQuantitySetRecord(store, extractor, { ...record, attributes }, readEntity, resolveCurrentUnit,
            deleted ? undefined : visit, { childRefs, onMissingMember: onMissing, onIncompleteSet });
        // Keep native identities for the journal check only. A complex-only
        // definition has no flat rows, but deleting it still edits the relationship source.
        const [globalId, , name] = attributes;
        if (!set && !ownSetIds.has(id) && typeof name === 'string' && names.has(name) && typeof globalId === 'string') {
            emptyRelated.set(setIdentityKey({ name, globalId }), { name, globalId, quantities: [] });
        }
        if (set) {
            let index = 0;
            for (const ref of attributes[5] as number[]) {
                const quantity = readEntity(ref);
                if (!quantity || quantity.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY') continue;
                const collected = set.quantities[index++];
                if (collected && typeof quantity.attributes[2] === 'number') {
                    const unit = resolveCurrentUnit(quantity.attributes[2]);
                    if (unit?.unitType) explicitUnitTypes.set(collected, unit.unitType);
                }
            }
        }
        // Complete native inventory can retain member-specific unit refusals.
        // Physical consumers reject that member without erasing valid siblings (#7376).
        return set ? [set] : [];
    });
    const { ownedGroups, visitOwn } = ownedGroupReader(onComplex, Boolean(onMissingMember));
    const ownQuantities = readSets([...ownSetIds], visitOwn);
    const quantities = [...ownQuantities];
    for (const set of quantities) keys.add(setIdentityKey(set));
    appendRelatedQuantitySets(quantities, ownSetIds, keys, relatedDefinitions, readSets, onComplex, ownedGroups, onMissingMember);
    if (names.size && journal.getQuantitiesForEntity) {
        const journalIndex = createQuantityJournalIndex();
        const base = journalIndex.toJournalSets(quantities);
        for (const set of base) emptyRelated.delete(setIdentityKey(set));
        base.push(...emptyRelated.values());
        const projected = journal.getQuantitiesForEntity(typeId, () => base);
        const ownedKeys = new Set(ownQuantities.map(setIdentityKey));
        for (const set of base) {
            if (ownedKeys.has(setIdentityKey(set)) || !names.has(set.name)) continue;
            const replacement = projected.find(candidate => setIdentityKey(candidate) === setIdentityKey(set));
            if (!replacement || JSON.stringify(replacement.quantities) !== JSON.stringify(set.quantities)) {
                throw new CurrentQuantityRefusal('Relationship-attached Type quantity edits are unsupported');
            }
        }
        if (quantities.some(set => names.has(set.name) && !set.globalId)) {
            throw new CurrentQuantityRefusal('Native quantity definition identity is missing');
        }
        const identified = quantities.filter(set => set.globalId);
        const nativeByGuid = new Map(identified.map(set => [set.globalId, set]));
        if (nativeByGuid.size !== identified.length) throw new CurrentQuantityRefusal('Native quantity definition identities are ambiguous');
        const updated = projected.filter(set => names.has(set.name) && !emptyRelated.has(setIdentityKey(set))).map(set => {
            const native = set.globalId ? nativeByGuid.get(set.globalId) : undefined;
            if (set.globalId && !native) throw new CurrentQuantityRefusal('Current quantity definition identity is unavailable');
            const nextOriginal = journalIndex.matchSet(native, set.quantities);
            return { name: set.name, globalId: set.globalId, quantities: set.quantities.map(q => {
                if (!Number.isFinite(q.value) || (q.value < 0 && q.type !== QuantityType.Number)) throw new CurrentQuantityRefusal('Current quantity journal measure is unavailable');
                const ifcType = Object.entries(QUANTITY_TYPE_MAP).find(([, kind]) => kind === q.type)?.[0];
                if (!ifcType) throw new CurrentQuantityRefusal('Current quantity journal kind is unsupported');
                const original = nextOriginal(q);
                if (q.unit !== original?.explicitUnit && q.unit !== undefined) {
                    const attribute = getAttributeNamesForSchema(ifcType, store.schemaVersion)[3];
                    const measure = attribute ? getAttributeTypeForSchema(ifcType, attribute, store.schemaVersion) : undefined;
                    const expected = measure ? measureUnit(measure) : undefined;
                    if (expected?.kind !== 'typed' || expected.unitType !== 'LENGTHUNIT') throw new CurrentQuantityRefusal('Current quantity journal unit is unresolved');
                    const projectIds = liveProjectIds(store, view);
                    const unitId = findSourceProjectLengthUnit(normalizeMapUnitName(q.unit), store, projectIds, id => view.isDeleted(id));
                    const resolved = unitId === null ? null : resolveCurrentUnit(unitId);
                    if (resolved?.unitType === 'LENGTHUNIT') return { name: q.name, type: q.type, value: q.value,
                        explicitUnit: resolved.resolved.symbol, explicitUnitSiScale: resolved.resolved.siScale };
                    throw new CurrentQuantityRefusal('Current quantity journal native unit is unavailable');
                }
                if (original?.explicitUnit && q.unit === original.explicitUnit) {
                    const attribute = getAttributeNamesForSchema(ifcType, store.schemaVersion)[3];
                    const measure = attribute ? getAttributeTypeForSchema(ifcType, attribute, store.schemaVersion) : undefined;
                    const expected = measure ? measureUnit(measure) : undefined;
                    if (!expected || expected.kind !== 'typed' || expected.unitType !== explicitUnitTypes.get(original)) throw new CurrentQuantityRefusal('Current quantity journal unit dimension is incompatible');
                }
                const edited = applyQuantityEdit(original, q, journal, typeId, set.name);
                if (!edited) throw new CurrentQuantityRefusal('Current quantity unit removal is unconfirmed');
                return edited;
            }) };
        });
        const replacements = new Map(updated.filter(set => set.globalId).map(set => [set.globalId, set]));
        const existingGuids = new Set(quantities.map(set => set.globalId));
        const ordered = quantities.flatMap(set => !names.has(set.name) || !ownedKeys.has(setIdentityKey(set))
            ? [set] : replacements.has(set.globalId) ? [replacements.get(set.globalId)!] : []);
        quantities.splice(0, quantities.length, ...ordered, ...updated.filter(set => !set.globalId || !existingGuids.has(set.globalId)));
    }
    return available(quantities.length ? { typeName: typeof type.attributes[2] === 'string' ? type.attributes[2] : type.type, typeId, quantities } : null);
}
