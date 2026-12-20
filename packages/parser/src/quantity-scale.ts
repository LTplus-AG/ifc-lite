/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import type { ProjectUnits } from './project-units.js';
import type { CollectedQuantity } from './quantity-collect.js';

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
 */
export function quantitySiScale(quantity: CollectedQuantity, units: ProjectUnits): number {
    if (quantity.explicitUnitUnresolved) return Number.NaN;
    if (quantity.explicitUnitSiScale !== undefined) return quantity.explicitUnitSiScale;

    switch (quantity.type) {
        case QuantityType.Length:
            return units.unitForMeasure('IfcLengthMeasure')?.siScale ?? 1;
        case QuantityType.Area: {
            const explicit = units.resolvedForUnitType('AREAUNIT')?.siScale;
            if (explicit !== undefined) return explicit;
            const length = units.unitForMeasure('IfcLengthMeasure')?.siScale ?? 1;
            return length ** 2;
        }
        case QuantityType.Volume: {
            const explicit = units.resolvedForUnitType('VOLUMEUNIT')?.siScale;
            if (explicit !== undefined) return explicit;
            const length = units.unitForMeasure('IfcLengthMeasure')?.siScale ?? 1;
            return length ** 3;
        }
        // A conversion-based project unit (tonne, minute) scales the value too (#11469).
        case QuantityType.Weight:
            return units.unitForMeasure('IfcMassMeasure')?.siScale ?? 1;
        case QuantityType.Time:
            return units.unitForMeasure('IfcTimeMeasure')?.siScale ?? 1;
        default:
            return 1;
    }
}
