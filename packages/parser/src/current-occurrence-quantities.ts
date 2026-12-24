/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isListingSetRecords } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { setRecords } from './current-property-sets.js';
import { hasDanglingDefinedTarget, relatedQuantitySetIds } from './defined-set-order.js';
import { EntityExtractor } from './entity-extractor.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import {
    effectiveMetadataRecord, entityTypeMutation, hasViewAttributeValue,
    matchesSourceIndexScope, SOURCE_ONLY_VIEW, sourceIndexScope, viewNewEntity,
    type MetadataReadView, type SourceIndexScope,
} from './effective-metadata-record.js';
import { resolveUnitByRef, type UnitEntityReader } from './project-units.js';
import {
    MAX_QUANTITY_REFERENCES, SOURCE_CHILD_BUDGET_FAILURE, sourceChildIds, sourceQuantityRead,
    missingMeasurements, MissingQuantityChild, readQuantitySetRecord, type CollectedQuantity, type QuantityEntityReader, type QuantityReadContext, type GroupReader, type ComplexVisitor, type CollectedQuantitySet,
} from './quantity-collect.js';
import { OccurrenceQuantityReadError } from './occurrence-quantity-read-error.js';
import { CurrentQuantityRefusal, refIds } from './current-type-relationships.js';
import { nativeChildRefs } from './current-type-quantity-helpers.js';
import { applyQuantityEdit, createQuantityJournalIndex, deletedQuantitySets, type QuantityJournalView } from './quantity-journal-match.js';

interface ComplexSetValidity { valid: boolean; childRefs: number }
interface ComplexValidityCache extends SourceIndexScope {
    revision: number | undefined;
    sets: Map<number, ComplexSetValidity>;
}
const complexValidityCaches = new WeakMap<IfcDataStore, WeakMap<MetadataReadView | IfcDataStore, ComplexValidityCache>>();

function complexValidityCache(store: IfcDataStore, view?: MetadataReadView): ComplexValidityCache {
    let byView = complexValidityCaches.get(store);
    if (!byView) { byView = new WeakMap(); complexValidityCaches.set(store, byView); }
    const key = view ?? store;
    const revision = view?.getMutationRevision();
    const cached = byView.get(key);
    if (cached && cached.revision === revision && matchesSourceIndexScope(cached, store)) return cached;
    const fresh: ComplexValidityCache = { revision, ...sourceIndexScope(store), sets: new Map() };
    if (!view || revision !== undefined) byView.set(key, fresh);
    return fresh;
}

const MAX_SETS = 256;
const MAX_UNIT_READS = 512;
const MEMBER_READ_FAILURE = 'Native occurrence quantity members are unreadable or exceed the read limit';
// Live sets share one reference budget. For a deleted name, tolerate up to
// three full duplicate sets before the matching unit source, so a fourth
// candidate can still supply the unit without an unbounded search.
const MAX_CANDIDATE_MEMBERS = 4 * MAX_QUANTITY_REFERENCES;

/** Read flat occurrence quantities from the on-demand index or stored table. */
export function readEntityQuantities(
    store: IfcDataStore, entityId: number, view?: MetadataReadView,
): CollectedQuantitySet[] {
    if (!store.onDemandQuantityMap || !store.source?.length) return store.quantities.getForEntity(entityId);
    if (isListingSetRecords()) return setRecords(store, 'IFCELEMENTQUANTITY', entityId, view);
    const ids = store.onDemandQuantityMap.get(entityId);
    return ids?.length ? readOccurrenceQuantities(store, ids, view) : [];
}

/** Occurrence quantities with the view's quantity journal applied. An edit that
 * names a different unit, or changes the measure type, is dropped and reported:
 * only the native record carries the unit reference needed to convert it.
 * Complex groups reach `onComplex` only from sets the journal keeps, and only
 * when their read succeeds; a refused group read keeps the flat result. */
export function readCurrentEntityQuantities(
    store: IfcDataStore, entityId: number, baseId: number, view: QuantityJournalView = SOURCE_ONLY_VIEW, onComplex?: ComplexVisitor,
): { sets: CollectedQuantitySet[]; refused: boolean; ids: readonly number[] } {
    // Table rows lose explicit units. Recover the source definitions from the graph
    // when a transported store omitted its on-demand index.
    const ids = relatedQuantitySetIds(store, baseId).filter(id => !view.isSetRecordDeleted?.(entityId, id));
    const deleted = deletedQuantitySets(view, entityId);
    // An empty base exposes journal-created sets. Only explicitly unit-bearing
    // replacements need the deleted source records, never their complex groups.
    const unitSources = new Set<string>();
    if (deleted.size && view.getQuantitiesForEntity) {
        for (const set of view.getQuantitiesForEntity(entityId, () => [])) {
            if (deleted.has(set.name) && set.quantities.some(q => q.unit !== undefined)) unitSources.add(set.name);
        }
    }
    const groups: Parameters<ComplexVisitor>[] = [];
    // A dangling IfcRelDefinesByProperties target is absent from onDemandQuantityMap
    // and directDefinedSetIds, and dropped from set-valued targets on view reads.
    let refused = hasDanglingDefinedTarget(store, baseId, view)
        || (entityId !== baseId && hasDanglingDefinedTarget(store, entityId, view));
    // A read past its limits is reported, not thrown. With a visitor, the flat
    // members may still stand once the complex children are left out.
    const readOrRefuse = (visit?: ComplexVisitor, checkComplex = false) => {
        try {
            return readOccurrenceQuantities(store, ids, view, visit, deleted, unitSources, () => { refused = true; }, checkComplex);
        } catch (error) {
            if (!(error instanceof OccurrenceQuantityReadError || error instanceof MissingQuantityChild)) throw error;
            refused = true;
            return null;
        }
    };
    let sets = readOrRefuse(onComplex && ((...group) => groups.push(group)), !onComplex);
    if (!sets) {
        groups.length = 0;
        sets = readOrRefuse() || [];
    }
    for (const group of groups) onComplex?.(...group);
    if (!view?.getQuantitiesForEntity) return { sets, refused, ids };
    const live = sets.filter(set => !deleted?.has(set.name));
    const journalIndex = createQuantityJournalIndex();
    const base = () => journalIndex.toJournalSets(live);
    // Keep empty instances so deleting the last member cannot shift a later
    // same-identity set onto the wrong native units.
    const remaining = [...live];
    const current = view.getQuantitiesForEntity(entityId, base, true).map(set => {
        const index = remaining.findIndex(s => s.name === set.name && s.globalId === set.globalId);
        const native = index < 0 ? undefined : remaining.splice(index, 1)[0];
        const nextOriginal = native ? journalIndex.matchSet(native, set.quantities) : undefined;
        // A recreated set has no source identity. Never combine units from
        // separate same-name instances or constrain a new project-unit member.
        const explicit = !native && unitSources.has(set.name) ? set.quantities.filter(q => q.unit !== undefined) : [];
        const source = explicit.length ? sets.find(s => s.name === set.name && explicit.every(q =>
            s.quantities.some(candidate => candidate.name === q.name && candidate.type === q.type && candidate.explicitUnit === q.unit))) : undefined;
        return { name: set.name, globalId: set.globalId, quantities: set.quantities.flatMap(q => {
            let original: CollectedQuantity | undefined;
            if (nextOriginal) {
                original = nextOriginal(q);
            } else if (q.unit !== undefined) {
                original = source?.quantities.find(candidate =>
                    candidate.name === q.name && candidate.type === q.type && candidate.explicitUnit === q.unit);
            }
            if (original) {
                if (native && missingMeasurements.has(original)) {
                    // Without mutation history, an unchanged placeholder cannot prove a measured zero.
                    const edited = view.getQuantityMutation
                        ? view.getQuantityMutation(entityId, set.name, q.name)
                        : q.value !== original.value || q.type !== original.type || q.unit !== original.explicitUnit;
                    if (!edited) return [original];
                }
                if (original.type === q.type) {
                    const edited = applyQuantityEdit(original, q, view, entityId, set.name);
                    if (edited) return [edited];
                }
            } else if (q.unit === undefined) return [{ name: q.name, type: q.type, value: q.value }];
            refused = true;
            return [];
        }) };
    });
    return { sets: current, refused, ids };
}

/** Native quantities and their nested members share one unit cache and read budget (#7379).
 * `startSet` gives the next set a fresh member budget within one overall cap; unit reads stay shared. */
function nativeReaders(store: IfcDataStore, extractor: EntityExtractor, view: MetadataReadView) {
    const readEntity: QuantityEntityReader = id => {
        const record = effectiveMetadataRecord(store, id, view);
        return record ? { ...record, expressId: id } : null;
    };
    let unitReads = 0;
    const readUnit: UnitEntityReader = id => {
        if (++unitReads > MAX_UNIT_READS) {
            throw new OccurrenceQuantityReadError('Native occurrence unit dependencies exceed the read limit');
        }
        const record = readEntity(id);
        if (record?.attributes.some(value => Array.isArray(value) && value.length > MAX_QUANTITY_REFERENCES)) {
            throw new OccurrenceQuantityReadError('Native occurrence unit references exceed the read limit');
        }
        return record;
    };
    const units = new Map<number, ReturnType<typeof resolveUnitByRef>>();
    const resolveUnit = (id: number) => {
        if (units.has(id)) return units.get(id) ?? null;
        const unit = resolveUnitByRef(extractor, store.entityIndex, id, readUnit);
        units.set(id, unit);
        return unit;
    };
    let members = 0;
    let total = 0;
    const charge = (refs: unknown, read: () => number[], refuseSet?: () => void) => {
        // Malformed lists still consume the shared budget. Only a bad top-level
        // list can be isolated to its set without losing other flat quantities.
        const size = Array.isArray(refs) ? refs.length : 0;
        members += size;
        if (members > MAX_QUANTITY_REFERENCES) throw new OccurrenceQuantityReadError(MEMBER_READ_FAILURE);
        total += size;
        if (total > MAX_CANDIDATE_MEMBERS) throw new OccurrenceQuantityReadError(MEMBER_READ_FAILURE);
        try {
            return read();
        } catch (error) {
            if (!(error instanceof CurrentQuantityRefusal)) throw error;
            if (!refuseSet) throw new OccurrenceQuantityReadError(MEMBER_READ_FAILURE);
            refuseSet();
            return [];
        }
    };
    const allowChildTokens = (groupId: number) => hasViewAttributeValue(view, groupId, 2, 'HasQuantities');
    return {
        readEntity, resolveUnit, allowChildTokens,
        totalMembers: () => members,
        startSet: () => { members = 0; },
        memberRefs: (refs: unknown, refuseSet?: () => void) => charge(refs, () => {
            // Quantities is mandatory. Preserve the flat reader's distinction between null and [].
            if (refs === null) throw new CurrentQuantityRefusal('Native quantity references are unreadable');
            return refIds(refs, MAX_QUANTITY_REFERENCES, false, refuseSet);
        }, refuseSet),
        childRefs: (refs: unknown[], groupId?: number) => charge(refs, () => nativeChildRefs(
            store, view, refs, MAX_QUANTITY_REFERENCES, groupId !== undefined && allowChildTokens(groupId))),
    };
}

export function readOccurrenceQuantities(
    store: IfcDataStore, qsetIds: readonly number[], view?: MetadataReadView, onComplex?: ComplexVisitor,
    deleted?: ReadonlySet<string>, unitSources?: ReadonlySet<string>, refuseSet?: () => void, checkComplex = false,
): CollectedQuantitySet[] {
    if (view && qsetIds.length > MAX_SETS) {
        throw new OccurrenceQuantityReadError('Native occurrence quantity sets exceed the read limit');
    }
    const extractor = new EntityExtractor(store.source);
    const native = view ? nativeReaders(store, extractor, view) : undefined;
    // Each deleted candidate can supply the replacement independently. They
    // share a unit cache and dependency limit, separate from the live sets.
    const sources = view && unitSources?.size ? nativeReaders(store, extractor, view) : undefined;
    const onMissingMember = (id?: number) => {
        if (id === undefined || !view?.isDeleted(id)) refuseSet?.();
    };
    const checkOnly = !onComplex && checkComplex;
    const validityCache = checkOnly ? complexValidityCache(store, view) : undefined;
    const sourceContext = !native ? sourceQuantityRead(onMissingMember) : undefined;
    const context = native ? { childRefs: native.childRefs, onMissingMember } : sourceContext!;
    const readSet = native?.readEntity ?? ((id: number) => {
        const ref = getEntityRefFromStore(store, id);
        return ref ? extractor.extractEntity(ref) : null;
    });
    const result: CollectedQuantitySet[] = [];
    let complexChildRefs = 0;
    let complexRefused = false;
    const usedRefs = () => (native ? native.totalMembers() : 0) + complexChildRefs;
    const refuseComplex = (budget = false): void => {
        complexRefused = true;
        if (refuseSet) refuseSet();
        else if (native) throw new OccurrenceQuantityReadError(MEMBER_READ_FAILURE);
        else throw new MissingQuantityChild(budget ? SOURCE_CHILD_BUDGET_FAILURE : 'Source quantity child is unavailable');
    };
    for (const id of new Set(qsetIds)) {
        const record = readSet(id);
        if (!record) {
            onMissingMember(id);
            continue;
        }
        if (native && record.type.toUpperCase() !== 'IFCELEMENTQUANTITY') continue;
        const name = record.attributes[2];
        const removed = typeof name === 'string' && deleted?.has(name);
        if (removed && !unitSources?.has(name)) continue;
        const attributes = [...record.attributes];
        const reader = removed ? sources : native;
        try {
            if (removed) reader?.startSet();
            if (reader) attributes[5] = reader.memberRefs(attributes[5], removed ? undefined : refuseSet);
            if (!removed && validityCache && !complexRefused) {
                if (usedRefs() > MAX_QUANTITY_REFERENCES) {
                    refuseComplex(true);
                } else {
                    const cached = validityCache.sets.get(id);
                    if (cached) {
                        if (!cached.valid) refuseComplex();
                        else {
                            complexChildRefs += cached.childRefs;
                            if (usedRefs() > MAX_QUANTITY_REFERENCES) refuseComplex(true);
                        }
                    } else {
                        let setValid = true;
                        let budgetAborted = false;
                        let setChildRefs = 0;
                        const setContext: QuantityReadContext = {
                            onMissingMember: (missingId?: number) => {
                                onMissingMember(missingId);
                                if (missingId !== undefined && !view?.isDeleted(missingId)
                                    && getEntityRefFromStore(store, missingId)?.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY') {
                                    setValid = false;
                                }
                            },
                            onComplexInvalid: () => { setValid = false; },
                            ...(sourceContext ? { sourceGroups: sourceContext.sourceGroups, sourceReadable: sourceContext.sourceReadable } : {}),
                            childRefs: (refs, groupId) => {
                                const remaining = MAX_QUANTITY_REFERENCES - usedRefs() - setChildRefs;
                                setChildRefs += refs.length;
                                if (refs.length > remaining) {
                                    budgetAborted = true;
                                    throw native
                                        ? new OccurrenceQuantityReadError(MEMBER_READ_FAILURE)
                                        : new MissingQuantityChild(SOURCE_CHILD_BUDGET_FAILURE);
                                }
                                if (!native) return sourceChildIds(refs);
                                return nativeChildRefs(store, view!, refs, remaining,
                                    groupId !== undefined && native.allowChildTokens(groupId));
                            },
                        };
                        const validateGroup: GroupReader = (_source, publish) => {
                            if (!setValid || budgetAborted) return;
                            try {
                                publish(undefined);
                            } catch (error) {
                                if (!(error instanceof OccurrenceQuantityReadError
                                    || error instanceof CurrentQuantityRefusal
                                    || error instanceof MissingQuantityChild)) throw error;
                                if (!budgetAborted) setValid = false;
                            }
                        };
                        const set = readQuantitySetRecord(store, extractor, { ...record, attributes },
                            reader?.readEntity, reader?.resolveUnit, validateGroup, setContext);
                        if (!setValid || (budgetAborted && setChildRefs > MAX_QUANTITY_REFERENCES)) {
                            validityCache.sets.set(id, { valid: false, childRefs: 0 });
                            refuseComplex(budgetAborted);
                        } else if (budgetAborted) {
                            refuseComplex(true);
                        } else {
                            validityCache.sets.set(id, { valid: true, childRefs: setChildRefs });
                            complexChildRefs += setChildRefs;
                        }
                        if (set) result.push(set);
                        continue;
                    }
                }
            }
            const complexReader: GroupReader | undefined = !removed && onComplex
                ? ((_source, publish) => publish(onComplex))
                : undefined;
            const flatReader: QuantityEntityReader | undefined = view && reader && !complexReader && !removed
                && (complexRefused || Boolean(validityCache))
                ? memberId => (!view.isDeleted(memberId) && !viewNewEntity(view, memberId)
                    && entityTypeMutation(view, memberId) === undefined
                    && getEntityRefFromStore(store, memberId)?.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY'
                    ? { expressId: memberId, type: 'IFCPHYSICALCOMPLEXQUANTITY', attributes: [] }
                    : reader.readEntity(memberId))
                : reader?.readEntity;
            const set = readQuantitySetRecord(store, extractor, { ...record, attributes }, flatReader, reader?.resolveUnit,
                complexReader, removed ? undefined : context);
            if (set) result.push(set);
        } catch (error) {
            // swallow-ok: an unreadable deleted candidate only matters if no replacement source matches.
            if (!removed || !(error instanceof OccurrenceQuantityReadError)) throw error;
        }
    }
    return result;
}
