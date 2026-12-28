/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unit of each row of `Quantities.parquet` (#15582). `Value` stays the number
 * the model states, which can be in the quantity's own unit or in that of the
 * project, so two equal numbers can be different sizes. `Unit` names the unit and
 * `Value * UnitSiScale` is the size in SI. Both are null where the unit is not
 * known: it is never guessed.
 */

import { iterateEffectiveEntities, type Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { standardUnit, type IfcDataStore } from '@ifc-lite/parser';
import { getEffectiveEntityIndex, type EffectiveEntityIndex } from './effective-index.js';
import { isIfcxStore } from './ifc5-ifcx-compose.js';
import { Ifc5QuantityUnits, SI_UNITS } from './ifc5-quantity-units.js';
import { buildIfc5TreeScope } from './ifc5-tree-scope.js';

export interface ParquetQuantityUnit {
    unit: string | null;
    siScale: number | null;
}

const UNKNOWN: ParquetQuantityUnit = { unit: null, siScale: null };

export class ParquetQuantityUnits {
    private readonly isIfcx: boolean;
    private readonly project: Ifc5QuantityUnits;

    constructor(
        store: IfcDataStore, effective: EffectiveEntityIndex | null, private readonly view: MutablePropertyView | null,
    ) {
        this.isIfcx = isIfcxStore(store);
        // Only with several projects does it matter which one an element belongs to.
        const projects = [...iterateEffectiveEntities(store, view ?? undefined, ['IfcProject'])];
        const parentOf = projects.length > 1
            ? buildIfc5TreeScope(store, effective ?? getEffectiveEntityIndex(store, null, false), view).parentOf
            : new Map<number, number>();
        this.project = new Ifc5QuantityUnits(store, view, parentOf);
    }

    unitOf(entityId: number, setName: string, quantity: Quantity): ParquetQuantityUnit {
        const { explicitUnit, explicitUnitSiScale, explicitUnitUnresolved, unit, type } = quantity;
        if (explicitUnitUnresolved) return UNKNOWN;
        if (explicitUnit !== undefined || explicitUnitSiScale !== undefined) {
            return { unit: explicitUnit ?? null, siScale: finite(explicitUnitSiScale) };
        }
        if (unit) return { unit, siScale: this.scaleOfNamed(entityId, setName, quantity, unit) };
        const si = SI_UNITS[type];
        // A count and a plain number have no unit.
        if (!si) return { unit: null, siScale: 1 };
        // An IFCX value without a unit is in SI.
        if (this.isIfcx) return { unit: si.symbol, siScale: 1 };
        const inherited = this.project.inheritedUnit(type, entityId);
        if (!inherited) return UNKNOWN;
        return { unit: inherited.symbol ?? (inherited.siScale === 1 ? si.symbol : null), siScale: inherited.siScale };
    }

    /** The size of a unit that an edit, or an IFCX file, gives by name. */
    private scaleOfNamed(entityId: number, setName: string, { name, type }: Quantity, unit: string): number | null {
        const row = this.view?.getQuantityMutation?.(entityId, setName, name, { includeReplaced: true });
        if (row?.unit === unit && row.unitSiScale !== undefined) return finite(row.unitSiScale);
        // The name of a standard unit means that unit, as in the STEP export. Any other one can be the project's own.
        const standard = standardUnit(unit, SI_UNITS[type]?.unitType);
        // What `ft` means in an IFCX file, only the file it came from knows.
        if (standard) return this.isIfcx && standard.conversion ? null : standard.siScale;
        const inherited = this.isIfcx ? null : this.project.inheritedUnit(type, entityId);
        return inherited?.symbol === unit ? inherited.siScale : null;
    }
}

const finite = (scale: number | undefined): number | null => scale !== undefined && Number.isFinite(scale) ? scale : null;
