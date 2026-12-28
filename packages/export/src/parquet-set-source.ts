/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which entities own rows of `Properties.parquet` and `Quantities.parquet`, and
 * the reader of their sets.
 *
 * The parser indexes the owners that an `IfcRelDefinesByProperties` names. A
 * type object names its sets itself, in `IfcTypeObject.HasPropertySets`, and
 * can have no such relation, so types are listed here from the entity table and
 * read through the parser's type readers. Those report a set that the type and
 * a relation both name once (#15581).
 */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractTypeEntityOwnProperties, extractTypeEntityOwnQuantities, readFileUnits, type IfcDataStore } from '@ifc-lite/parser';
import { isStepBackedStore } from './ifc5-ifcx-compose.js';
import { isStepTypeObject } from './ifc5-pset-properties.js';
import { asMetadataReadView, copySetIdentity } from './step-overlay-property-base.js';

export interface ParquetSetSource<S> {
    /** Owners in the source. Those that only the session edited or created come from the view. */
    ids: ReadonlySet<number>;
    /** The sets of one owner before the property and quantity edits of the view. */
    read: (id: number) => S[];
    /** The bulk table holds every row, so its columns can be copied as they are. */
    isBulkOnly: boolean;
}

type View = MutablePropertyView | null;

function withTypeOwners<S extends object>(
    store: IfcDataStore, view: View, indexed: Iterable<number>, isBulk: boolean,
    read: (id: number) => S[], readOwn: (id: number) => S[],
): ParquetSetSource<S> {
    const ids = new Set(indexed);
    let hasTypes = false;
    if (isStepBackedStore(store)) {
        for (const id of store.entities.expressId) {
            if (!isStepTypeObject(store, view, id)) continue;
            hasTypes = true;
            ids.add(id);
        }
    }
    return {
        ids,
        isBulkOnly: isBulk && !hasTypes,
        read: id => {
            if (!isStepTypeObject(store, view, id)) return read(id);
            const own = readOwn(id);
            // The type reader applies record edits of the view, so its empty answer can be a removal: only a
            // bulk table, whose rows need no record in the source, still has something to add to it.
            return own.length > 0 || (view && !isBulk) ? own : read(id);
        },
    };
}

export function parquetPropertySource(store: IfcDataStore, view: View): ParquetSetSource<PropertySet> {
    const { properties } = store;
    const isBulk = properties.entityId.length > 0;
    return withTypeOwners<PropertySet>(
        store, view, isBulk ? properties.entityIndex.keys() : store.onDemandPropertyMap?.keys() ?? [], isBulk,
        isBulk ? id => properties.getForEntity(id) : id => store.getProperties(id),
        id => extractTypeEntityOwnProperties(store, id, asMetadataReadView(view)).map(set => copySetIdentity(set, {
            name: set.name,
            globalId: set.globalId ?? '',
            properties: set.properties as PropertySet['properties'],
            ...(set.predefined ? { predefined: true as const } : {}),
        })),
    );
}

export function parquetQuantitySource(store: IfcDataStore, view: View): ParquetSetSource<QuantitySet> {
    const { quantities } = store;
    const isBulk = quantities.entityId.length > 0;
    return withTypeOwners<QuantitySet>(
        store, view, isBulk ? quantities.entityIndex.keys() : store.onDemandQuantityMap?.keys() ?? [], isBulk,
        isBulk ? bulkQuantityReader(store) : id => store.getQuantities(id),
        id => extractTypeEntityOwnQuantities(store, id, asMetadataReadView(view), { strict: false }),
    );
}

/**
 * The rows of the bulk table. Its sets report a unit given as text; the unit of
 * a row that points at an `IfcUnit` record is read here from that record (#15582).
 */
function bulkQuantityReader(store: IfcDataStore): (id: number) => QuantitySet[] {
    const { quantities: table, strings } = store;
    const units = new Map<number, ReturnType<typeof readFileUnits>[number] | undefined>();
    const unitOf = (unitId: number) => {
        if (!units.has(unitId)) units.set(unitId, isStepBackedStore(store) ? readFileUnits(store, [unitId])[0] : undefined);
        return units.get(unitId);
    };
    return id => {
        const sets = table.getForEntity(id);
        const taken = new Map<QuantitySet, number>();
        for (const row of table.entityIndex.get(id) ?? []) {
            const name = strings.get(table.qsetName[row]), globalId = strings.get(table.qsetGlobalId[row]);
            const set = sets.find(each => each.name === name && (each.globalId ?? '') === globalId);
            if (!set) continue;
            // A set keeps the order of its rows.
            const at = taken.get(set) ?? 0;
            taken.set(set, at + 1);
            const unitId = table.unitId[row];
            if (!(unitId > 0) || !set.quantities[at]) continue;
            const unit = unitOf(unitId);
            set.quantities[at] = {
                ...set.quantities[at],
                ...(unit ? { explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale } : { explicitUnitUnresolved: true as const }),
            };
        }
        return sets;
    };
}
