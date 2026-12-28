/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The project-unit lookups `readSubject` needs to say what unit a property
 * or quantity value is recorded in (#5300) and what factor turns it into SI
 * (#5225). One memoised `ProjectUnits` per store, from the same
 * `extractProjectUnits` resolver that backs unit display and the IDS
 * bridge's scaling.
 */

import {
  declaredProjectUnits,
  extractProjectUnits,
  fileUnitByName,
  measureUnit,
  projectUnitSiScale,
  quantitySiScale,
  ProjectUnits,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';

const projectUnitsCache = new WeakMap<object, ProjectUnits | null>();

/** `store`'s project units, or `null` when it has neither a source to read them from nor units stated for it (a shared model). */
export function projectUnitsOf(store: IfcDataStore): ProjectUnits | null {
  const stated = store.entityIndex && declaredProjectUnits(store.entityIndex);
  if (stated) return stated;
  let units = projectUnitsCache.get(store);
  if (units === undefined) {
    units = store.source?.length && store.entityIndex ? extractProjectUnits(store.source, store.entityIndex) : null;
    projectUnitsCache.set(store, units);
  }
  return units;
}

export const QUANTITY_MEASURE_TYPE: Partial<Record<QuantityType, string>> = {
  [QuantityType.Length]: 'IfcLengthMeasure',
  [QuantityType.Area]: 'IfcAreaMeasure',
  [QuantityType.Volume]: 'IfcVolumeMeasure',
  [QuantityType.Weight]: 'IfcMassMeasure',
  [QuantityType.Time]: 'IfcTimeMeasure',
};

/** Canonical physical dimension token for an IFC measure type (`LENGTHUNIT`, `AREAUNIT`, ..., or `MONETARY`), or `undefined` when dimensionless/untyped. */
export function measureDimension(measureType: string | undefined): string | undefined {
  const measure = measureType ? measureUnit(measureType) : undefined;
  if (!measure || measure.kind === 'dimensionless') return undefined;
  return measure.kind === 'typed' ? measure.unitType : 'MONETARY';
}

/** The project's display unit for IFC measure type `measureType`, if any. */
export function projectUnitSymbol(store: IfcDataStore, measureType: string | undefined): string | undefined {
  if (!measureType) return undefined;
  return projectUnitsOf(store)?.unitForMeasure(measureType)?.symbol;
}

/**
 * SI factor of a value of IFC measure type `measureType` recorded in the
 * project's units, or `undefined` when the type has no unit (a label, a
 * count, a ratio). Area and volume use the project's declared AREAUNIT /
 * VOLUMEUNIT and fall back to the length unit squared / cubed, the rule
 * `quantitySiScale` and the IDS bridge already apply. A unit with an offset
 * (°F) has no factor alone, so it is `undefined` too. `NaN` when the unit
 * cannot be read: the value has one, so it is not comparable as it is (#14926).
 */
export function projectSiScale(store: IfcDataStore, measureType: string | undefined): number | undefined {
  const measure = measureType ? measureUnit(measureType) : undefined;
  if (!measureType || !measure) return undefined;
  const units = projectUnitsOf(store);
  if (!units) return undefined;
  if (measure.kind !== 'typed') return units.unitForMeasure(measureType)?.siScale;
  if (units.resolvedForUnitType(measure.unitType)?.siOffset !== undefined) return undefined;
  return projectUnitSiScale(units, measure.unitType);
}

/**
 * SI factor of a property's own `unit`. An edited value has only the name of its unit when it came with a copied
 * element, so its size is that of the file's unit of this name. `NaN` when that is not known either.
 */
export function ownUnitSiScale(
  store: IfcDataStore,
  { unit, unitSiScale, unitSiOffset }: { unit: string; unitSiScale?: number; unitSiOffset?: number },
): number | undefined {
  if (unitSiOffset !== undefined) return undefined;
  if (unitSiScale !== undefined) return unitSiScale;
  const named = fileUnitByName(store, unit);
  return named?.siOffset !== undefined ? undefined : named?.siScale ?? Number.NaN;
}

/** SI factor of one collected quantity: its explicit `Unit`, else the project unit for its type; `NaN` as above. */
export function quantityValueSiScale(
  store: IfcDataStore,
  quantity: { type: number; value: number; explicitUnitSiScale?: number; explicitUnitUnresolved?: true },
): number | undefined {
  if (!QUANTITY_MEASURE_TYPE[quantity.type as QuantityType]) return quantity.explicitUnitSiScale;
  const units = projectUnitsOf(store);
  // An own unit, readable or not, needs no project unit.
  if (!units && quantity.explicitUnitSiScale === undefined && !quantity.explicitUnitUnresolved) return undefined;
  return quantitySiScale({ name: '', ...quantity }, units ?? ProjectUnits.empty());
}
