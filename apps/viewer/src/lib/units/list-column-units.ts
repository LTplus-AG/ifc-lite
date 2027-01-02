/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single per-column unit resolution shared by the Lists on-screen table and
 * its export (issue #1573 follow-up). Given the columns (with
 * `quantityType`/`dataType` populated by `executeList`), the per-model
 * declared units, and the user's display-unit overrides, this picks ONE
 * target unit per convertible column and converts every row into it -
 * single-target normalization, not "convert each row into its own model's
 * unit" - so a summed / federated column is correct-by-construction (a sum
 * across mixed-unit models is meaningless otherwise) and the on-screen table
 * and the export can never disagree, because both call this resolver.
 */

import type { CellValue, ColumnDefinition } from '@ifc-lite/lists';
import { measureUnit, type ProjectUnits } from '@ifc-lite/parser';
import { alternativesForUnitType } from './alternatives.js';
import { convertValue, resolveFromUnit, type LinearUnit } from './convert.js';
import { knownProjectUnit, QUANTITY_TYPE_UNIT } from './display.js';

/** The unit-KIND a column resolves to: the unit-type token used to look up
 *  declared units / overrides, plus the SI default symbol to fall back to
 *  when no model declares it. */
interface ColumnUnitKind {
  unitType: string;
  defaultSymbol: string;
}

export function isLayerThickness(col: ColumnDefinition): boolean {
  return col.source === 'material' && col.propertyName === 'LayerThickness';
}

/** `undefined` for a column with no unit semantics (not a quantity, and not
 *  a typed measure property) - i.e. non-convertible. */
function columnUnitKind(col: ColumnDefinition): ColumnUnitKind | undefined {
  if (col.mixedDimensions) return undefined;
  if (isLayerThickness(col)) return { unitType: 'LENGTHUNIT', defaultSymbol: 'm' };
  if (col.quantityType !== undefined) {
    const entry = QUANTITY_TYPE_UNIT[col.quantityType];
    return entry ? { unitType: entry.unitType, defaultSymbol: entry.defaultSymbol } : undefined;
  }
  if (col.dataType) {
    const m = measureUnit(col.dataType);
    if (m?.kind === 'typed') return { unitType: m.unitType, defaultSymbol: m.defaultSymbol };
  }
  return undefined;
}

/** IFC lets a project declare no explicit `AREAUNIT`/`VOLUMEUNIT` at all —
 *  the file then means "derive it from `LENGTHUNIT`", squared for area and
 *  cubed for volume (a millimetre-authored 1 m² is stored raw as `1e6`, not
 *  `1e3`). Same fallback `quantitySiScale` (`@ifc-lite/parser`) and IDS's
 *  `resolveMeasureScales` already implement; kept in sync by
 *  `AREA_VOLUME_POWER`'s two entries rather than a general power lookup. */
const AREA_VOLUME_POWER: Record<string, number> = { AREAUNIT: 2, VOLUMEUNIT: 3 };

/**
 * A model's SOURCE unit for `kind.unitType`, as a `LinearUnit`: its explicit
 * declaration (through {@link resolveFromUnit}, so a curated affine unit like
 * DEGREE_CELSIUS keeps its offset) when present, else — for AREAUNIT/VOLUMEUNIT
 * only — the length unit's scale raised to the matching power. `undefined`
 * when the model declares neither.
 *
 * The length-derived branch is built directly as `{scale, offset: 0}`
 * rather than round-tripped through `resolveFromUnit` (unlike the declared
 * branch): area/volume units are never affine, and `resolveFromUnit` picks a
 * curated alternative by SYMBOL — `kind.defaultSymbol` ('m²'/'m³') collides
 * with the real SI m²/m³ alternative (scale 1), which would silently discard
 * the derived scale and read every row as already-SI. Not to be used for the
 * TARGET side: `resolveTarget` intentionally treats "no model declares this
 * unit-type" as "fall to the SI default", not "adopt the first model's
 * implied unit" — the target is one fixed unit for the whole column, and its
 * own SI-default branch already gives it a well-defined scale of 1.
 */
function sourceUnitFor(pu: ProjectUnits, kind: ColumnUnitKind): (LinearUnit & { symbol: string }) | undefined {
  const declared = pu.resolvedForUnitType(kind.unitType);
  if (declared) {
    const lin = resolveFromUnit(kind.unitType, declared);
    return { scale: lin.scale, offset: lin.offset, symbol: declared.symbol };
  }
  const power = AREA_VOLUME_POWER[kind.unitType];
  // An area unit that is declared but cannot be read is not the square of the length unit (#14926).
  if (power === undefined || !pu.isOmitted(kind.unitType)) return undefined;
  // Derive only from a DECLARED length unit: `unitForMeasure` falls back to
  // the SI metre, which would label a unit-less file's areas `m²` (#4833).
  if (!pu.resolvedForUnitType('LENGTHUNIT')) return undefined;
  const length = pu.unitForMeasure('IfcLengthMeasure');
  if (!length) return undefined;
  const exponent = power === 2 ? '²' : '³';
  return { scale: length.siScale ** power, offset: 0, symbol: `${length.symbol}${exponent}` };
}

/** The unit `pu` gives a number of this kind, its SI default where the kind is left out; undefined when it cannot be read. */
function readUnit(pu: ProjectUnits, kind: ColumnUnitKind): LinearUnit | undefined {
  return sourceUnitFor(pu, kind)
    ?? (knownProjectUnit(pu, kind) ? resolveFromUnit(kind.unitType, { symbol: kind.defaultSymbol, siScale: 1 }) : undefined);
}

const sameUnit = (a: LinearUnit, b: LinearUnit): boolean => a.scale === b.scale && (a.offset ?? 0) === (b.offset ?? 0);

/**
 * A number of IFC measure type `dataType`, written in the units of one project of a file, in those of another (#14634).
 * Undefined where one of the two units is not known, and for money in another currency, as there is no rate.
 */
export function convertBetweenProjects(value: number, dataType: string, from: ProjectUnits, to: ProjectUnits): number | undefined {
  const measure = measureUnit(dataType);
  if (from === to || !measure || measure.kind === 'dimensionless') return value;
  if (measure.kind === 'monetary') return from.monetary()?.symbol === to.monetary()?.symbol ? value : undefined;
  const kind = { unitType: measure.unitType, defaultSymbol: measure.defaultSymbol };
  const source = readUnit(from, kind);
  const target = readUnit(to, kind);
  if (!source || !target) return undefined;
  return sameUnit(source, target) ? value : convertValue(value, source, target);
}

/** Resolve a model's source symbol for a typed IFC measure, including derived area/volume units. */
export function sourceUnitSymbolForMeasure(pu: ProjectUnits, dataType: string): string | null {
  const measure = measureUnit(dataType);
  if (measure?.kind !== 'typed') return null;
  return sourceUnitFor(pu, { unitType: measure.unitType, defaultSymbol: measure.defaultSymbol })?.symbol ?? null;
}

interface TargetUnit extends LinearUnit {
  symbol: string;
}

/** Resolves ONE target unit per column and converts raw cell values (given
 *  their owning row's modelId) into it. */
export interface ListColumnUnitResolver {
  /** The column's target display symbol, or `null` when it isn't
   *  convertible (no quantity/measure unit semantics). */
  unitSymbol(colIndex: number): string | null;
  /** The unit a particular model declares for a column, before conversion. */
  sourceUnitSymbol(colIndex: number, modelId: string): string | null;
  /** The column's target unit as a conversion target, for a value whose
   *  source unit is NOT the model's declared one (a property's own explicit
   *  `Unit`); `null` for a non-convertible column. */
  targetUnit(colIndex: number): (LinearUnit & { symbol: string }) | null;
  /** Convert `rawValue` (as declared by model `modelId`) into the column's
   *  target unit. Passes through unchanged - never throws - for a
   *  non-convertible column, a non-finite/non-numeric value, or an
   *  unrecognized `modelId` (its source unit can't be resolved safely). */
  convertCell(colIndex: number, rawValue: CellValue, modelId: string): CellValue;
}

/**
 * Build the shared resolver. `modelUnits` insertion order determines
 * "first-contributing" (the model whose declared unit becomes the target)
 * when no override picks the target explicitly.
 */
export function resolveListColumnUnits(
  columns: ColumnDefinition[],
  modelUnits: Map<string, ProjectUnits>,
  overrides: Record<string, string>,
): ListColumnUnitResolver {
  const kinds = columns.map(columnUnitKind);
  const targets = kinds.map((kind, i) => (kind ? resolveTarget(kind, modelUnits, overrides, isLayerThickness(columns[i])) : undefined));

  return {
    unitSymbol(colIndex) {
      return targets[colIndex]?.symbol ?? null;
    },
    sourceUnitSymbol(colIndex, modelId) {
      if (isLayerThickness(columns[colIndex])) return 'm';
      const kind = kinds[colIndex];
      const pu = modelUnits.get(modelId);
      return kind && pu ? sourceUnitFor(pu, kind)?.symbol ?? null : null;
    },
    targetUnit(colIndex) {
      return targets[colIndex] ?? null;
    },
    convertCell(colIndex, rawValue, modelId) {
      const kind = kinds[colIndex];
      const target = targets[colIndex];
      if (!kind || typeof rawValue !== 'number' || !Number.isFinite(rawValue)) return rawValue;
      // Unknown everywhere: one model's numbers share a unit and can be added up, those of several may not.
      if (!target) return modelUnits.size > 1 ? `${rawValue} ?` : rawValue;
      // Parser layer thickness is already in metres even when project units are unavailable.
      if (isLayerThickness(columns[colIndex])) return convertValue(rawValue, { scale: 1, offset: 0 }, target);
      const pu = modelUnits.get(modelId);
      if (!pu) return rawValue;
      // A number in a unit nobody knows is not in this column's: it is shown as doubtful, and no sum counts it.
      const from = readUnit(pu, kind);
      if (!from) return `${rawValue} ?`;
      // Identity short-circuit: when the row's declared unit already equals the
      // target (single model, no override — the common case), skip the round
      // trip. `v * s / s` is NOT an FP identity for non-power-of-two scales
      // (877 in a foot file would become 876.9999999999999 and leak into the
      // raw-number XLSX export), and it also sidesteps any offset asymmetry.
      if (sameUnit(from, target)) return rawValue;
      return convertValue(rawValue, from, target);
    },
  };
}

/** Pick the target unit for a column: the override when it names a valid
 *  curated alternative, else the first model (in `modelUnits` insertion
 *  order) that declares this unit-type, else the measure's SI default. */
function resolveTarget(
  kind: ColumnUnitKind,
  modelUnits: Map<string, ProjectUnits>,
  overrides: Record<string, string>,
  alwaysMetres: boolean,
): TargetUnit | undefined {
  // Where no model knows the unit, neither does the column, whatever unit is chosen for display: the numbers stay as
  // they are, without a symbol. Layer thickness is in metres in every model.
  const units = [...modelUnits.values()];
  if (!alwaysMetres && units.length > 0 && units.every((pu) => !knownProjectUnit(pu, kind))) return undefined;
  const overrideId = overrides[kind.unitType];
  if (overrideId) {
    const option = alternativesForUnitType(kind.unitType).find((o) => o.id === overrideId);
    if (option) return { scale: option.scale, offset: option.offset, symbol: option.symbol };
  }
  // Resolve the target through `resolveFromUnit` too, so the source and target
  // sides of the SAME declared unit are computed symmetrically. `ResolvedUnit`
  // carries only a scale, but `resolveFromUnit` recovers a curated unit's affine
  // offset by symbol (e.g. a file declaring DEGREE_CELSIUS): building the target
  // as `{offset: 0}` while the source recovers `+273.15` would shift every
  // temperature by 273.15 with no override set.
  for (const pu of modelUnits.values()) {
    const declared = pu.resolvedForUnitType(kind.unitType);
    if (declared) {
      const lin = resolveFromUnit(kind.unitType, declared);
      return { scale: lin.scale, offset: lin.offset, symbol: declared.symbol };
    }
  }
  const def = resolveFromUnit(kind.unitType, { symbol: kind.defaultSymbol, siScale: 1 });
  return { scale: def.scale, offset: def.offset, symbol: kind.defaultSymbol };
}

/** Whether a number of `rows` is without a known unit in `converted`, and so out of every sum. The list engine already
 *  gives a quantity as text when its own unit has no place in the column. */
export function leavesOutNumbers(rows: readonly { values: CellValue[] }[], converted: readonly { values: CellValue[] }[],
  columns: readonly ColumnDefinition[]): boolean {
  return rows.some((row, r) => row.values.some((value, i) => typeof converted[r]?.values[i] === 'string'
    && (typeof value === 'number' || columns[i]?.quantityType !== undefined)));
}
