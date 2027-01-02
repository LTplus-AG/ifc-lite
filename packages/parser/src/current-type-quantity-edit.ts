/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities, type Quantity } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { liveProjectIds } from './current-project-units.js';
import { propertyRecord } from './current-property-record.js';
import { CurrentQuantityRefusal } from './current-type-relationships.js';
import type { MetadataReadView } from './effective-metadata-record.js';
import { EntityExtractor } from './entity-extractor.js';
import { resolveCurrentUnit } from './named-units.js';
import { missingMeasurements, type CollectedQuantity } from './quantity-collect.js';
import type { QuantityUnitEdit } from './quantity-journal-match.js';
import { editedQuantityUnit, quantityUnitNeed, unitChoices } from './unit-choice.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function isMissingQuantity(q: CollectedQuantity): boolean {
    return Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || missingMeasurements.has(q);
}

function markMissingQuantity(target: CollectedQuantity): CollectedQuantity {
    missingMeasurements.add(target);
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
    return target;
}

type ExplicitUnit = Pick<CollectedQuantity, 'explicitUnit' | 'explicitUnitSiScale' | 'explicitUnitUnresolved'>;
/** Quantities read although their unit in the file is refused, as an edit may replace that unit. */
export const refusedUnits = new WeakMap<CollectedQuantity, CurrentQuantityRefusal>();
/** Refuses a quantity that still needs a unit that was refused (#7353). */
export function requireUnit<T extends CollectedQuantity>(quantity: T): T {
    const refusal = refusedUnits.get(quantity);
    if (refusal) throw refusal;
    return quantity;
}

/** The unit a quantity of `ifcType` reads in once an edit named `name` and the model is saved. */
export type NamedUnitReader = (name: string, ifcType: string) => ExplicitUnit;

/** Reads the units edits name as the STEP export writes them (#14775). Make one per state of the session. */
export function namedUnitReader(store: IfcDataStore, view: MetadataReadView): NamedUnitReader {
    const extractor = new EntityExtractor(store.source);
    let projects: number[] | undefined;
    const choices = unitChoices({
        store, view,
        projectIds: () => projects ??= liveProjectIds(store, view),
        idsOf: types => types.flatMap(type => Array.from(iterateEffectiveEntities(store, view, [type]), row => row.expressId)),
        isDeleted: id => view.isDeleted(id),
        canName: id => !view.isDeleted(id),
    });
    return (name, ifcType) => {
        const choice = choices.choose(name, quantityUnitNeed(ifcType, store.schemaVersion));
        if (choice.kind === 'project') return {};
        if (choice.kind === 'standard') return { explicitUnit: choice.unit.symbol, explicitUnitSiScale: choice.unit.siScale };
        const unit = choice.kind === 'record'
            ? resolveCurrentUnit(store, extractor, choice.id, id => propertyRecord(store, id, view, extractor), true)?.resolved : undefined;
        // The number stays visible, but nothing may read it in the project's unit: the edit meant another one.
        return unit && Number.isFinite(unit.siScale) && unit.siScale > 0
            ? { explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale } : { explicitUnitUnresolved: true };
    };
}

/**
 * One row of a type's edited set. `original` is the quantity in the file, and
 * `edit` what the session says of it; a view that cannot say leaves it out,
 * and the row's own unit tells what changed.
 */
export function editedTypeQuantity(
    original: CollectedQuantity | undefined, row: Quantity, ifcType: string,
    edit: QuantityUnitEdit | undefined, tracked: boolean, readUnit: NamedUnitReader,
): CollectedQuantity {
    const keepMissing = isMissingQuantity(row)
        || (original !== undefined && isMissingQuantity(original) && (!tracked || !edit)
            && row.value === original.value && row.type === original.type && row.unit === original.explicitUnit);
    const finish = (result: CollectedQuantity): CollectedQuantity => (keepMissing ? markMissingQuantity(result) : result);
    const quantity = { name: row.name, type: row.type, value: row.value };
    if (!original) return finish(row.unit === undefined ? quantity : { ...quantity, ...readUnit(row.unit, ifcType) });
    const symbol = original.explicitUnit;
    const stated = tracked ? edit : row.unit === symbol ? undefined : { unit: row.unit, unitRemoved: row.unit === undefined };
    // The view and its edit have to tell the same unit; otherwise which one the row is in is unknown.
    if (row.unit !== (stated?.unitRemoved ? undefined : stated?.unit ?? symbol)) {
        throw new CurrentQuantityRefusal('Current quantity unit removal is unconfirmed');
    }
    const unit = editedQuantityUnit(stated, original.type === row.type, symbol);
    if (unit === 'kept') return finish({ ...requireUnit(original), ...quantity });
    return finish(typeof unit === 'object' ? { ...quantity, ...readUnit(unit.named, ifcType) } : quantity);
}
