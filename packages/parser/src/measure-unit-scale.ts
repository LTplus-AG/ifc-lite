/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { propertyRecord, propertyReference } from './current-property-record.js';
import { standardUnit } from './named-units.js';
import { statedUnitType } from './unit-record-type.js';
import type { ProjectUnits } from './project-units.js';
import { measureUnit, unitSiOffset } from './project-units-symbols.js';
import type { CollectedQuantity } from './quantity-collect.js';
import { projectUnitSiScale, QUANTITY_UNIT_TYPE, quantitySiScale } from './quantity-scale.js';

/**
 * Scale a property value to base SI, using the file's declared units.
 *
 * An `IfcPropertySingleValue` measure (`IfcLengthMeasure`, `IfcAreaMeasure`,
 * `IfcPositiveLengthMeasure`, …) is stored in the project's raw author unit —
 * exactly like an `IfcElementQuantity` (`Qto_`) quantity, which the IDS
 * property bridge and the model-diff quantity path both already scale before
 * comparing. Nothing scaled the property-value path: a wall re-exported from a
 * metre-authored file (`IfcLengthMeasure(2.5)`) into a millimetre-authored one
 * (`IfcLengthMeasure(2500.)`), with no edit to the design at all, hashed to two
 * different `dataHash` values in every model-diff adapter — the file was
 * misreported as `modified · data` on every quantified element.
 *
 * `dataType` is the on-demand extractor's IFC measure tag, read off the typed
 * STEP value itself (`parsePropertyValue`, `on-demand-extractors.ts`), so this
 * resolves for any project-scoped measure `ProjectUnits.unitForMeasure` knows —
 * length, area, volume, and the rest of the measure table — not only the three
 * the `Qto_` quantity path special-cases. A property whose declared type has no
 * project-scoped unit (a label, an identifier, a dimensionless ratio) resolves
 * no unit and passes through unscaled, same as a value with no `dataType` at
 * all — this function is a no-op for every property it should not touch.
 * A unit with an additive SI offset (`IfcConversionBasedUnitWithOffset`, °F)
 * and a temperature in °C apply it too, so 68 °F and 20 °C scale to 293.15 K.
 */
export function scaleMeasureValue(
  value: unknown,
  dataType: string | undefined,
  projectUnits: ProjectUnits,
): unknown {
  if (typeof value !== 'number' || !dataType) return value;
  const unit = projectUnits.unitForMeasure(dataType);
  if (!unit) return value;
  const measure = measureUnit(dataType);
  const offset = unitSiOffset(unit, measure?.kind === 'typed' ? measure.unitType : undefined);
  return unit.siScale !== 1 || offset !== 0 ? value * unit.siScale + offset : value;
}

/**
 * Below this a value counts as 0, because it can be what is left of computing: coordinates for a length (stored in single
 * precision too, so 1e-6 m), an area, a volume or an angle, and the zero point of °C or °F for a temperature.
 */
const NEARLY_ZERO: Readonly<Record<string, number | undefined>> = {
  LENGTHUNIT: 1e-6, AREAUNIT: 1e-9, VOLUMEUNIT: 1e-9, PLANEANGLEUNIT: 1e-9, THERMODYNAMICTEMPERATUREUNIT: 1e-9,
};

/** The same for a number without a unit, such as an IfcReal or a ratio: 1 - 0.9 - 0.1 leaves -2.8e-17. */
const NEARLY_ZERO_WITHOUT_UNIT = 1e-15;

/**
 * Round a value in SI so that computing noise is no difference, but a small value stays apart from another one. A
 * property and a quantity that describe the same physical value hash identically, in a file in mm and in one in m.
 *
 * - From 0.1 upwards: 4 decimals. Below: 4 significant digits, so an expansion coefficient of 1.2e-5 is not 0.
 * - {@link NEARLY_ZERO} is 0 where noise can arise. Any other value is 0 only when it is 0, because a vapour
 *   permeability of 2e-10 is real. `unitType` says what the value measures. Without one the value can still have a unit,
 *   so the limit for a number without a unit is in {@link scaledPropertyValue}, not here.
 * - 13 significant digits come first. Else 1000.05 mm and 1.00005 m would round to different sides. Not from 1e9
 *   upwards: there they are fewer than 4 decimals, and would make two large whole numbers one. A converted value loses
 *   its noise there in {@link roundConverted}.
 *
 * Non-finite input (NaN, Infinity — a malformed STEP value) passes through unrounded rather than collapsing to 0, so it
 * still hashes as the distinct, non-numeric-looking value it is instead of silently matching every other malformed one.
 */
export function roundToScale(value: number, unitType?: string): number {
  if (!Number.isFinite(value)) return value;
  const exact = Math.abs(value) < 1e9 ? Number(value.toPrecision(13)) : value;
  const size = Math.abs(exact);
  if (size === 0 || size < ((unitType !== undefined && NEARLY_ZERO[unitType]) || 0)) return 0;
  return size < 0.1 ? Number(exact.toPrecision(4)) : Math.round(exact * 1e4) / 1e4;
}

/**
 * {@link roundToScale} for `value` converted to `si`. From 1e9 upwards a conversion leaves noise in the 4 decimals
 * (260.958 GPa is not exactly 260958000000 Pa), so 15 digits come first. A number that needs no conversion keeps them all.
 */
function roundConverted(value: number, si: number, unitType?: string): number {
  return roundToScale(si !== value && Math.abs(si) >= 1e9 ? Number(si.toPrecision(15)) : si, unitType);
}

type PropertyUnit = Pick<Property, 'unit' | 'unitSiScale' | 'unitSiOffset'>;

/**
 * An IfcReal can be a length or an area. Read UnitType from the referenced
 * unit when the source row is available, since a custom name can be ambiguous.
 * Rows without a source record can still identify a standard unit by name.
 */
function explicitDimension(property: PropertyUnit, store?: IfcDataStore): string | undefined {
  if (store && 'expressId' in property && typeof property.expressId === 'number') {
    const row = propertyRecord(store, property.expressId);
    if (row?.type.toUpperCase() === 'IFCPROPERTYSINGLEVALUE') {
      const ref = propertyReference(row.attributes[3]);
      if (ref !== null) return statedUnitType(propertyRecord(store, ref)) ?? undefined;
    }
  }
  return property.unit ? standardUnit(property.unit)?.unitType : undefined;
}

/** What a property's value measures, as a unit type: by its measure, or for a plain number by the property's own unit. */
export function propertyDimension(property: PropertyUnit & Pick<Property, 'dataType'>, store?: IfcDataStore): string | undefined {
  const measure = property.dataType ? measureUnit(property.dataType) : undefined;
  return measure?.kind === 'typed' ? measure.unitType : explicitDimension(property, store);
}

/**
 * Three arguments give the rounded scalar in SI. For content comparisons,
 * pass the property and its store to retain the dimension alongside the
 * number. A property's own Unit takes precedence over the project assignment.
 */
export function scaledPropertyValue(
  value: unknown,
  dataType: string | undefined,
  projectUnits: ProjectUnits,
  property?: PropertyUnit,
  store?: IfcDataStore,
): unknown {
  if (typeof value !== 'number') return value;
  const measure = dataType ? measureUnit(dataType) : undefined;
  const unitType = measure?.kind === 'typed' ? measure.unitType : undefined;
  if (property?.unit !== undefined) {
    const { unit, unitSiScale } = property;
    // A dangling STEP reference is local to this file, never a cross-file identity.
    if (unitSiScale === undefined) return inUnknownUnit(value, '');
    const dimension = unitType ?? explicitDimension(property, store);
    const offset = unitSiOffset({ symbol: unit, siOffset: property.unitSiOffset }, dimension);
    const scaled = roundConverted(value, value * unitSiScale + offset, dimension);
    return dimension && dimension !== 'USERDEFINED'
      ? { UnitType: dimension, value: scaled }
      : { unit, value: scaled };
  }
  if (unitType && Number.isNaN(projectUnitSiScale(projectUnits, unitType))) {
    return inUnknownUnit(value, unreadUnitText(projectUnits, unitType));
  }
  const scaled = scaleMeasureValue(value, dataType, projectUnits);
  if (typeof scaled !== 'number') return scaled;
  const rounded = unitType === undefined && Math.abs(scaled) < NEARLY_ZERO_WITHOUT_UNIT ? 0 : roundConverted(value, scaled, unitType);
  return property && unitType ? { UnitType: unitType, value: rounded } : rounded;
}

/**
 * The same for a quantity: its rounded SI value, or {@link inUnknownUnit} when
 * its own unit or the project's cannot be read. How the file writes an own
 * unit is not kept with the quantity, so only the number tells two apart then.
 */
export function scaledQuantityValue(quantity: CollectedQuantity, projectUnits: ProjectUnits): number | string {
  const scale = quantitySiScale(quantity, projectUnits), unitType = QUANTITY_UNIT_TYPE[quantity.type];
  if (!Number.isNaN(scale)) return roundConverted(quantity.value, quantity.value * scale, unitType);
  return inUnknownUnit(quantity.value, quantity.explicitUnitUnresolved || !unitType ? '' : unreadUnitText(projectUnits, unitType));
}

/** How the file writes the unit that cannot be read: an area or volume unit that it leaves out fails with its length unit. */
function unreadUnitText(projectUnits: ProjectUnits, unitType: string): string {
  return projectUnits.writtenAs(projectUnits.isOmitted(unitType) ? 'LENGTHUNIT' : unitType);
}

/**
 * A number in a unit that cannot be read, to compare with another file's
 * (#14926). As a bare number it would equal the same number in any other unit,
 * and as `NaN` it would equal every other unknown one. So it is compared as the
 * number in the file, together with how the file writes the unit.
 */
function inUnknownUnit(value: number, writtenAs: string): string {
  return `${roundToScale(value)} ? ${writtenAs}`.trimEnd();
}
