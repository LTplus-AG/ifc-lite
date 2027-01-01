/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Units with a zero point of their own (°C, °F). Not in `measure-units.ts`: the viewer loads that file at startup, and
 * `propertyDimension` belongs to the parts of the parser that it loads later.
 */

import { fileUnitByName, propertyDimension, unitSiOffset, type IfcDataStore } from '@ifc-lite/parser';
import { measureDimension, projectUnitsOf } from './measure-units.js';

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
