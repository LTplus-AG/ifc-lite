/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer-side helpers that map a property's raw IFC measure type (`dataType`)
 * or a quantity's `QuantityType` onto the file's declared display unit
 * (issue #1573).
 *
 * These are thin wrappers around `ProjectUnits` (the canonical resolver in
 * `@ifc-lite/parser`, mirrored in Rust at `rust/core/src/project_units/`) -
 * they never re-implement unit resolution, only adapt its result to what the
 * property/quantity cards need.
 *
 * `resolveMeasureDisplay` / `resolveQuantityDisplay` extend that with the
 * NON-DESTRUCTIVE display-unit converter (issue #1573 proposal 2): when the
 * user has picked an alternative unit for a unit-KIND (e.g.
 * VOLUMETRICFLOWRATEUNIT -> m³/h), values render CONVERTED into it. The
 * underlying model / mutation value is never touched, only the rendered
 * number and symbol change.
 */

import { type Quantity, QuantityType } from '@ifc-lite/data';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { measureUnit, projectUnitSiScale, quantitySiScale, type ProjectUnits, type ResolvedUnit } from '@ifc-lite/parser';
import { alternativesForUnitType } from './alternatives.js';
import { convertValue, resolveFromUnit } from './convert.js';

/**
 * Resolve the display unit symbol for a property's raw IFC measure type
 * (e.g. "IFCVOLUMETRICFLOWRATEMEASURE"). Returns `null` when `dataType` is
 * absent, or when the measure is dimensionless / non-measure (labels,
 * ratios, counts, ...).
 */
export function formatMeasureUnit(dataType: string | undefined, projectUnits: ProjectUnits): string | null {
  const m = dataType ? measureUnit(dataType) : undefined;
  if (!m || m.kind === 'dimensionless') return null;
  return (m.kind === 'typed' ? knownProjectUnit(projectUnits, m) : projectUnits.monetary())?.symbol ?? null;
}

/** Maps a `QuantityType` (from `@ifc-lite/data`) to the unit-type token used
 *  to look up the file's declared unit, plus the SI default symbol to fall
 *  back to when the file declares nothing for that type. `null` for Count,
 *  which never has a unit. */
export const QUANTITY_TYPE_UNIT: Record<number, { unitType: string; defaultSymbol: string } | null> = {
  [QuantityType.Length]: { unitType: 'LENGTHUNIT', defaultSymbol: 'm' },
  [QuantityType.Area]: { unitType: 'AREAUNIT', defaultSymbol: 'm²' },
  [QuantityType.Volume]: { unitType: 'VOLUMEUNIT', defaultSymbol: 'm³' },
  [QuantityType.Count]: null,
  [QuantityType.Weight]: { unitType: 'MASSUNIT', defaultSymbol: 'kg' },
  [QuantityType.Time]: { unitType: 'TIMEUNIT', defaultSymbol: 's' },
  // IfcQuantityNumber is an IfcNumericMeasure: dimensionless, like Count.
  [QuantityType.Number]: null,
};

/** The project's unit of one kind, or its SI default; `null` when it cannot be read, or when the file leaves out an
 *  area or volume unit next to a length unit that cannot be read (#14926). */
export function knownProjectUnit(projectUnits: ProjectUnits, { unitType, defaultSymbol }: { unitType: string; defaultSymbol: string }): ResolvedUnit | null {
  return Number.isNaN(projectUnitSiScale(projectUnits, unitType)) ? null : projectUnits.unitForType(unitType, defaultSymbol);
}

/**
 * Resolve the display unit symbol for a quantity's `QuantityType`. Returns
 * `null` for Count (and any unrecognized type); otherwise prefers the file's
 * declared unit for that unit-type and falls back to the SI default symbol,
 * unless the unit is known to be unreadable: then there is none to show.
 */
export function formatQuantityUnit(quantityType: number, projectUnits: ProjectUnits): string | null {
  const entry = QUANTITY_TYPE_UNIT[quantityType];
  if (!entry) return null;
  return knownProjectUnit(projectUnits, entry)?.symbol ?? null;
}

/** Result of resolving a value's display: the unit symbol to render (the
 *  file's declared/default unit, or the user's override), and the value
 *  CONVERTED into it - `null` when no override applies (render the raw
 *  value as before) or the input wasn't a finite number. */
export interface UnitDisplay {
  unit: string | null;
  converted: number | null;
}

function resolveLiteralUnitDisplay(
  value: unknown, symbol: string, unitType: string | undefined, overrides: Record<string, string>,
): UnitDisplay {
  if (unitType && typeof value === 'number' && Number.isFinite(value)) {
    const choices = alternativesForUnitType(unitType);
    const from = choices.find(option => option.symbol === symbol);
    const to = choices.find(option => option.id === overrides[unitType]);
    if (from && to) return { unit: to.symbol, converted: convertValue(value, from, to) };
  }
  return { unit: symbol, converted: null };
}

/**
 * Resolve a property's display value + unit, honoring a per-unit-type
 * display-unit override (issue #1573 proposal 2). Falls back to
 * {@link formatMeasureUnit}'s unconverted symbol (`converted: null`) when
 * `dataType` carries no measure semantics, the unit-type has no override, or
 * `value` isn't a finite number - callers keep rendering their existing
 * parsed display value in that case.
 */
export function resolveMeasureDisplay(
  value: unknown,
  dataType: string | undefined,
  projectUnits: ProjectUnits,
  overrides: Record<string, string>,
  projectUnitsAvailable = true,
  authoredUnit?: string,
): UnitDisplay {
  const m = dataType ? measureUnit(dataType) : undefined;
  if (authoredUnit) return resolveLiteralUnitDisplay(value, authoredUnit, m?.kind === 'typed' ? m.unitType : undefined, overrides);
  if (!projectUnitsAvailable) return { unit: null, converted: null };
  if (m?.kind === 'typed' && typeof value === 'number' && Number.isFinite(value)) {
    const optionId = overrides[m.unitType];
    const option = optionId ? alternativesForUnitType(m.unitType).find((o) => o.id === optionId) : undefined;
    if (option) {
      // A typed measure resolves to the SI default when the file declares nothing,
      // so null here is a declared unit with an unreadable scale (#4690) or an
      // omitted area/volume inheriting an unreadable length unit (#15057): leave
      // the value unconverted and unlabelled rather than treat it as SI (#9958).
      const fileUnit = knownProjectUnit(projectUnits, m);
      if (!fileUnit) return { unit: null, converted: null };
      const from = resolveFromUnit(m.unitType, fileUnit);
      return { unit: option.symbol, converted: convertValue(value, from, option) };
    }
  }
  return { unit: formatMeasureUnit(dataType, projectUnits), converted: null };
}

/**
 * Resolve a quantity's display value + unit, honoring a per-unit-type
 * display-unit override (issue #1573 proposal 2). Mirrors
 * {@link resolveMeasureDisplay} for `QuantityType`-keyed values.
 */
export function resolveQuantityDisplay(
  value: number,
  quantityType: number,
  projectUnits: ProjectUnits,
  overrides: Record<string, string>,
  quantity?: Quantity,
  projectUnitsAvailable = true,
): UnitDisplay {
  if (quantity?.explicitUnitUnresolved) return { unit: null, converted: null };
  const explicit = quantity?.explicitUnitSiScale !== undefined && quantity.explicitUnit !== undefined;
  const entry = QUANTITY_TYPE_UNIT[quantityType];
  if (quantity?.unit && !explicit) return resolveLiteralUnitDisplay(value, quantity.unit, entry?.unitType, overrides);
  if (!projectUnitsAvailable && !explicit) return { unit: null, converted: null };
  if (entry && Number.isFinite(value)) {
    const optionId = overrides[entry.unitType];
    const option = optionId ? alternativesForUnitType(entry.unitType).find((o) => o.id === optionId) : undefined;
    if (option) {
      const fileUnit = explicit && quantity
        ? { symbol: quantity.explicitUnit!, siScale: quantitySiScale(quantity, projectUnits) }
        : knownProjectUnit(projectUnits, entry);
      if (!fileUnit) return { unit: null, converted: null };
      const from = resolveFromUnit(entry.unitType, fileUnit);
      return { unit: option.symbol, converted: convertValue(value, from, option) };
    }
  }
  return { unit: explicit ? quantity!.explicitUnit! : formatQuantityUnit(quantityType, projectUnits), converted: null };
}

/**
 * The one number format of the property, quantity and structural cards (#9950): in the app locale,
 * six significant digits or three decimals, whichever keeps more, so a stated 0.0125 m stays 0.0125 m
 * and 1,234,567.891 N keeps its fraction. `roundingPriority` is ES2023 Intl; the viewer's lib is ES2022,
 * hence the cast.
 */
const MEASURE_NUMBER = { maximumFractionDigits: 3, maximumSignificantDigits: 6, roundingPriority: 'morePrecision' } as Intl.NumberFormatOptions;
export function formatMeasureNumber(locale: string, n: number): string {
  return formatLocaleNumber(locale, n, MEASURE_NUMBER);
}

/** Format a converted numeric value for display: locale-aware, capped at 4
 *  fraction digits (the values here are already unit-converted, so more
 *  precision would just be scale-factor noise). The measure tools use this;
 *  the property, quantity and structural cards use {@link formatMeasureNumber}. */
export function formatConverted(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}
