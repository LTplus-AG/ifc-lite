/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The project-unit lookups `readSubject` needs to say what unit a property
 * or quantity value is recorded in (#5300) and what factor turns it into SI
 * (#5225). One memoised `ProjectUnits` per project of a store, from the same
 * `extractProjectUnits` resolver that backs unit display and the IDS
 * bridge's scaling.
 */

import {
  declaredProjectUnits,
  extractProjectUnits,
  fileUnitByName,
  measureUnit,
  projectUnitSiScale,
  propertyDimension,
  quantitySiScale,
  resolveOwningIfcProjectId,
  unitSiOffset,
  ProjectUnits,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { QuantityType } from '@ifc-lite/data';

const projectUnitsCache = new WeakMap<object, ProjectUnits | null>();

const ownerUnitsCache = new WeakMap<object, Map<number, ProjectUnits>>();

/**
 * `store`'s project units, or `null` when it has neither a source to read them from nor units stated for it (a shared
 * model). With `expressId`, those of the project that entity belongs to in the file as loaded (#14634): the first
 * project's where the owner is not known, and for what an owner without a length unit leaves out.
 */
export function projectUnitsOf(store: IfcDataStore, expressId?: number): ProjectUnits | null {
  const stated = store.entityIndex && declaredProjectUnits(store.entityIndex);
  if (stated) return stated;
  let units = projectUnitsCache.get(store);
  if (units === undefined) {
    units = store.source?.length && store.entityIndex ? extractProjectUnits(store.source, store.entityIndex) : null;
    projectUnitsCache.set(store, units);
  }
  if (!units || expressId === undefined) return units;
  const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, expressId);
  if (owner === undefined) return units;
  let byOwner = ownerUnitsCache.get(store);
  if (!byOwner) ownerUnitsCache.set(store, byOwner = new Map());
  let own = byOwner.get(owner);
  if (!own) {
    own = extractProjectUnits(store.source, store.entityIndex, owner).withFileUnits(units);
    byOwner.set(owner, own);
  }
  return own;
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

/** The display unit of the entity's project for IFC measure type `measureType`, if any. */
export function projectUnitSymbol(store: IfcDataStore, measureType: string | undefined, expressId: number): string | undefined {
  if (!measureType) return undefined;
  return projectUnitsOf(store, expressId)?.unitForMeasure(measureType)?.symbol;
}

/** `si = value * scale + offset`, for a temperature in °C or °F: its zero is not that of kelvin. */
export interface OffsetUnit { scale: number; offset: number }

/** `value` in SI, without the last digits that the sum adds: 68 °F is 293.15 K, not 293.15000000000003. */
export function offsetToSi(value: number, { scale, offset }: OffsetUnit): number {
  return Number((value * scale + offset).toPrecision(15));
}

/**
 * The unit of a property value when it has its own zero point, else `undefined`. Such a value has no SI factor, so
 * `projectSiScale` and `ownUnitSiScale` say `undefined` for it.
 */
export function offsetUnitOf(
  store: IfcDataStore,
  property: { unit?: string; unitSiScale?: number; unitSiOffset?: number; dataType?: string },
  expressId: number,
): OffsetUnit | undefined {
  const { unit, unitSiScale, unitSiOffset: siOffset, dataType } = property;
  // The property's own unit says that a plain number is a temperature.
  const unitType = unit === undefined ? measureDimension(dataType) : propertyDimension(property, store);
  const resolved = unit === undefined ? dataType && unitType ? projectUnitsOf(store, expressId)?.unitForMeasure(dataType) : undefined
    : unitSiScale !== undefined ? { symbol: unit, siScale: unitSiScale, siOffset } : fileUnitByName(store, unit);
  const offset = resolved ? unitSiOffset(resolved, unitType) : 0;
  return resolved && offset !== 0 ? { scale: resolved.siScale, offset } : undefined;
}

/**
 * SI factor of a value of IFC measure type `measureType` recorded in the
 * units of the entity's project, or `undefined` when the type has no unit (a label, a
 * count, a ratio). Area and volume use the project's declared AREAUNIT /
 * VOLUMEUNIT and fall back to the length unit squared / cubed, the rule
 * `quantitySiScale` and the IDS bridge already apply. A unit with an offset
 * (°F) has no factor alone, so it is `undefined` too. `NaN` when the unit
 * cannot be read: the value has one, so it is not comparable as it is (#14926).
 */
export function projectSiScale(store: IfcDataStore, measureType: string | undefined, expressId: number): number | undefined {
  const measure = measureType ? measureUnit(measureType) : undefined;
  if (!measureType || !measure) return undefined;
  const units = projectUnitsOf(store, expressId);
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
  expressId: number,
): number | undefined {
  if (!QUANTITY_MEASURE_TYPE[quantity.type as QuantityType]) return quantity.explicitUnitSiScale;
  const units = projectUnitsOf(store, expressId);
  // An own unit, readable or not, needs no project unit.
  if (!units && quantity.explicitUnitSiScale === undefined && !quantity.explicitUnitUnresolved) return undefined;
  return quantitySiScale({ name: '', ...quantity }, units ?? ProjectUnits.empty());
}
