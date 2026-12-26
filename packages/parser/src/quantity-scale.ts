/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import type { ProjectUnits } from './project-units.js';
import type { CollectedQuantity } from './quantity-collect.js';

const LENGTH_POWER: Readonly<Record<string, number>> = { AREAUNIT: 2, VOLUMEUNIT: 3 };

/**
 * SI per project unit of one kind. An area or volume unit that the file leaves
 * out follows its length unit, and any other kind it leaves out is SI. `NaN`
 * for a kind whose unit is declared but cannot be read, or is not known: such
 * a number has no SI value, and taking it as SI is wrong without a sign (#14926).
 */
export function projectUnitSiScale(units: ProjectUnits, unitType: string): number {
    const declared = units.resolvedForUnitType(unitType);
    if (declared) return declared.siScale;
    if (!units.isOmitted(unitType)) return Number.NaN;
    const power = LENGTH_POWER[unitType];
    return power === undefined ? 1 : projectUnitSiScale(units, 'LENGTHUNIT') ** power;
}

/** The unit kind of a quantity; none for a count or a plain number. */
export const QUANTITY_UNIT_TYPE: Readonly<Record<number, string | undefined>> = {
    [QuantityType.Length]: 'LENGTHUNIT',
    [QuantityType.Area]: 'AREAUNIT',
    [QuantityType.Volume]: 'VOLUMEUNIT',
    [QuantityType.Weight]: 'MASSUNIT',
    [QuantityType.Time]: 'TIMEUNIT',
};

/**
 * SI scale factor for a `Qto_` value, preferring its explicit `Unit` and then
 * resolving against the project's declared units.
 *
 * An `IfcQuantityLength`/`Area`/`Volume` is stored in the project's raw
 * author unit exactly like an `IfcPropertySingleValue` of the matching
 * measure type — the value is not pre-converted to SI by the exporter. A
 * consumer that hashes or otherwise compares `CollectedQuantity.value`
 * across two files (or against a base-SI literal) as-is therefore reads a
 * project's choice of length unit as a change in the design itself: the
 * same 2 m wall authored in millimetres carries the raw value `2000`
 * instead of `2`.
 *
 * `Weight` and `Time` scale by the project's `MASSUNIT`/`TIMEUNIT` (a value in
 * a tonne project is in tonnes); `1` for `Count`/`Number`.
 *
 * Area and Volume scale by the SQUARE and CUBE of the length factor (a
 * millimetre-authored 1 m² is stored as `1e6`, not `1e3`) — but only as a
 * FALLBACK: `IFC` lets a project declare an explicit `AREAUNIT`/`VOLUMEUNIT`
 * with no arithmetic relationship to `LENGTHUNIT`, so the file's own
 * declaration is preferred and the length-derived power is used only when
 * the project declares none. An explicit member `Unit` always wins; IFC uses
 * it specifically to let a quantity depart from its containing project's
 * assignment.
 *
 * `NaN` when the unit that counts, its own or the project's, cannot be read.
 */
export function quantitySiScale(quantity: CollectedQuantity, units: ProjectUnits): number {
    if (quantity.explicitUnitUnresolved) return Number.NaN;
    if (quantity.explicitUnitSiScale !== undefined) return quantity.explicitUnitSiScale;

    const unitType = QUANTITY_UNIT_TYPE[quantity.type];
    return unitType ? projectUnitSiScale(units, unitType) : 1;
}
