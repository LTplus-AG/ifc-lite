/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { resolveUnitByRef, type UnitEntityReader } from './project-units.js';
import {
    readQuantitySetRecord, type QuantityEntityReader, type ComplexVisitor, type CollectedQuantitySet,
} from './quantity-collect.js';
import { OccurrenceQuantityReadError } from './occurrence-quantity-read-error.js';

const MAX_SETS = 256;
const MAX_MEMBERS = 4_096;
const MAX_UNIT_READS = 512;

/** Use the same occurrence inventory for flat quantities and optional complex groups. */
export function readEntityQuantities(
    store: IfcDataStore, entityId: number, view?: MetadataReadView, onComplex?: ComplexVisitor,
): CollectedQuantitySet[] {
    if (!store.onDemandQuantityMap || !store.source?.length) return store.quantities.getForEntity(entityId);
    const ids = store.onDemandQuantityMap.get(entityId);
    return ids?.length ? readOccurrenceQuantities(store, ids, view, onComplex) : [];
}

/** Native quantities and their nested members share one unit cache and read budget (#7379). */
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
        if (record?.attributes.some(value => Array.isArray(value) && value.length > MAX_MEMBERS)) {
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
    const charge = (refs: unknown) => {
        if (!Array.isArray(refs) || (members += refs.length) > MAX_MEMBERS) {
            throw new OccurrenceQuantityReadError('Native occurrence quantity members are unreadable or exceed the read limit');
        }
    };
    return { readEntity, resolveUnit, charge };
}

export function readOccurrenceQuantities(
    store: IfcDataStore, qsetIds: readonly number[], view?: MetadataReadView, onComplex?: ComplexVisitor,
): CollectedQuantitySet[] {
    if (view && qsetIds.length > MAX_SETS) {
        throw new OccurrenceQuantityReadError('Native occurrence quantity sets exceed the read limit');
    }
    const extractor = new EntityExtractor(store.source);
    const native = view ? nativeReaders(store, extractor, view) : undefined;
    const readSet = native?.readEntity ?? ((id: number) => {
        const ref = getEntityRefFromStore(store, id);
        return ref ? extractor.extractEntity(ref) : null;
    });
    const result: CollectedQuantitySet[] = [];
    for (const id of qsetIds) {
        const record = readSet(id);
        if (!record || (native && record.type.toUpperCase() !== 'IFCELEMENTQUANTITY')) continue;
        native?.charge(record.attributes[5]);
        const set = readQuantitySetRecord(store, extractor, record, native?.readEntity, native?.resolveUnit, onComplex, native?.charge);
        if (set) result.push(set);
    }
    return result;
}
