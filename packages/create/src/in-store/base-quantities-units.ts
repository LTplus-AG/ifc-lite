/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type QuantitySet } from '@ifc-lite/data';
import { declaredProjectUnits, extractProjectUnits, projectUnitSiScale, type IfcDataStore } from '@ifc-lite/parser';
import { toNativeLength } from './anchor.js';

/** Name, type and value in SI. */
export type QuantityRow = readonly [string, QuantityType.Length | QuantityType.Area | QuantityType.Volume, number];

interface UnitScales {
  /** SI per project unit; `NaN` where the unit is not known. */
  readonly area: number;
  readonly volume: number;
  /** False where a length read from the model is a number in a unit that cannot be read, and not metres. */
  readonly lengthKnown: boolean;
}

const cache = new WeakMap<IfcDataStore, UnitScales>();

/** IfcQuantityArea and IfcQuantityVolume are written in the project's own units for those measures. */
export function quantityUnitScales(store: IfcDataStore): UnitScales {
  const known = cache.get(store);
  if (known) return known;
  const units = !store.entityIndex ? null
    : declaredProjectUnits(store.entityIndex) ?? (store.source?.length ? extractProjectUnits(store.source, store.entityIndex) : null);
  // The length reader also knows some units by their name alone.
  const lengthKnown = !units || store.lengthUnitSource === 'declared' || !Number.isNaN(projectUnitSiScale(units, 'LENGTHUNIT'));
  const scale = (unitType: string): number => {
    if (!units) return 1;
    // Not known where the file declares the kind in a way that cannot be read, or leaves it out next to such a length unit.
    if (!lengthKnown || Number.isNaN(projectUnitSiScale(units, unitType))) return Number.NaN;
    // One that the file leaves out next to a known length unit is written in SI, as rooms and roofs are.
    return units.resolvedForUnitType(unitType)?.siScale ?? 1;
  };
  const scales = { area: scale('AREAUNIT'), volume: scale('VOLUMEUNIT'), lengthKnown };
  if (Number.isNaN(scales.area) || Number.isNaN(scales.volume)) {
    console.warn('[quantities] a unit of this model cannot be read; the areas or volumes that need it are left out');
  }
  cache.set(store, scales);
  return scales;
}

/** Twelve significant figures: 5 x 0.2 x 3 reads 3, not 3.0000000000000004. */
const clean = (value: number): number => Number(value.toPrecision(12));

/**
 * `rows` in the project's units. One whose unit is not known is left out: a number in square metres would pass for the
 * file's own unit, whatever that is (#14926). A length stays as the model has it, so it is right in any unit.
 */
export function toQuantitySet(store: IfcDataStore, lengthUnitScale: number, name: string, rows: readonly QuantityRow[]): QuantitySet {
  const { area, volume } = quantityUnitScales(store);
  const native = (type: QuantityRow[1], metric: number): number => type === QuantityType.Length
    ? toNativeLength({ lengthUnitScale }, metric) : metric / (type === QuantityType.Area ? area : volume);
  return { name, quantities: rows.flatMap(([quantity, type, metric]) => {
    const value = clean(native(type, metric));
    return Number.isNaN(value) && !Number.isNaN(metric) ? [] : [{ name: quantity, type, value }];
  }) };
}
