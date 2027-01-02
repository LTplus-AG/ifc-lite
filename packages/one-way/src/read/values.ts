/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type Property, type Quantity } from '@ifc-lite/data';
import {
  EntityExtractor, measureUnit, projectUnitSiScale, quantitySiScale, scaleMeasureValue,
  unitSiOffset, type ExtractedProperty, type ProjectUnits,
} from '@ifc-lite/parser';
import type { State } from '../core/opened-file.js';
import type { Value } from '../types/model.js';

export interface Cell { value: Value; unit: string | null; text: string }
export type PropertyRow = Property | ExtractedProperty;
type Scalar = string | number | boolean;

function member(text: string, type?: string): Scalar | null {
  if (!text.trim()) return null;
  if (type === 'IFCBOOLEAN' || type === 'IFCLOGICAL') {
    if (text === '.T.' || text === 'true') return true;
    if (text === '.F.' || text === 'false') return false;
    return null;
  }
  if (type === 'IFCINTEGER' && !Number.isSafeInteger(Number(text))) return text;
  if (type && (type.endsWith('MEASURE') || type === 'IFCREAL' || type === 'IFCINTEGER')) return Number(text);
  return text;
}

/** Keep full precision here. The rounded values for comparing models would
 * lose digits in sums, especially for areas or volumes authored in feet. */
export function scaled(value: Scalar, type: string | undefined, units: ProjectUnits, property?: PropertyRow): Scalar | null {
  if (typeof value !== 'number') return typeof value === 'string' && !value.trim() ? null : value;
  const measure = type && measureUnit(type);
  const dimension = measure && measure.kind === 'typed' ? measure.unitType : undefined;
  let result: unknown;
  if (property?.unit !== undefined) {
    if (property.unitSiScale === undefined) return null;
    result = value * property.unitSiScale + unitSiOffset({ symbol: property.unit, siOffset: property.unitSiOffset }, dimension);
  } else {
    if (dimension && !Number.isFinite(projectUnitSiScale(units, dimension))) return null;
    result = scaleMeasureValue(value, type, units);
  }
  return typeof result === 'number' && Number.isFinite(result) ? result : null;
}

/** A reference and an untyped number both decode to a number. Only the STEP token distinguishes them. */
function reference(state: State, row: PropertyRow, extractor: EntityExtractor): boolean {
  if (!('expressId' in row) || typeof row.expressId !== 'number') return false;
  // @raw-entity-enumeration-ok the selected property's original token kind
  const ref = state.store.entityIndex.byId.get(row.expressId) ?? state.store.deferredEntityIndex?.get(row.expressId);
  return !!ref && extractor.isReference(ref, 2);
}

export function propertyCell(state: State, row: PropertyRow, units: ProjectUnits, extractor: EntityExtractor, bad: () => void): Cell {
  const { dataType, value, values } = row;
  const unit = row.unit ?? (dataType && units.unitForMeasure(dataType)?.symbol) ?? null;
  const text = value == null ? '' : String(value);
  const failed = (): Cell => { bad(); return { value: null, text, unit }; };
  if (values || Array.isArray(value)) {
    const types = 'valueDataTypes' in row ? row.valueDataTypes : undefined;
    const items = values ?? (Array.isArray(value) ? value : []);
    const out: Scalar[] = [];
    for (const [i, item] of items.entries()) {
      const type = types?.[i] ?? dataType;
      if (Array.isArray(item)) return failed();
      const raw = typeof item === 'string' ? member(item, type) : item;
      if (raw === null) continue;
      const converted = scaled(raw, type, units, row);
      if (converted === null) return failed();
      out.push(converted);
    }
    return { value: out.length ? out : null, unit, text: items.join(', ') };
  }
  if (value === null || (typeof value === 'string' && !value.trim())) return { value: null, text, unit };
  if (typeof value === 'number' && !dataType && reference(state, row, extractor)) return failed();
  if (row.structure === 'reference' && typeof value === 'string' && /^#\d+$/.test(value)) return failed();
  const converted = scaled(value, dataType, units, row);
  return converted === null ? failed() : { value: converted, text, unit };
}

const measures: Partial<Record<QuantityType, string>> = {
  [QuantityType.Length]: 'IfcLengthMeasure', [QuantityType.Area]: 'IfcAreaMeasure',
  [QuantityType.Volume]: 'IfcVolumeMeasure', [QuantityType.Weight]: 'IfcMassMeasure',
  [QuantityType.Time]: 'IfcTimeMeasure',
};

export function quantityCell(row: Quantity, units: ProjectUnits, bad: () => void): Cell {
  const measure = measures[row.type];
  const unit = row.explicitUnit ?? (measure && units.unitForMeasure(measure)?.symbol) ?? null;
  const value = row.value * quantitySiScale(row, units);
  if (!Number.isFinite(value)) bad();
  return { value: Number.isFinite(value) ? value : null, unit, text: String(row.value) };
}
