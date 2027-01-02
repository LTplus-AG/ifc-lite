/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unified host-side quantity column planner for `bim.export.csv(..., { targetUnits, quantityColumns })`.
 *
 * Scans all exported entities once to build structured `(setName, quantityName,
 * kind, unitSymbol, unitSiScale)` columns without parsing header strings:
 * discovers columns past any sample cap, keeps readable zero (`0`) and
 * opening-only Door/Window fallback columns, disambiguates colliding unit
 * symbols by SI scale (e.g. `GrossWeight (ton, 907.18474 kg)`), and validates
 * `maxColumns` with truncation warnings naming every cut-off column.
 */

import type { BimBackend, EntityAttributeData, EntityData, EntityRef, ProjectUnitsData, PropertySetData, QuantityData, QuantitySetData } from '../types.js';
import {
  clearMixedUnitColumns,
  convertOpeningAttr,
  findExactPropertyByColumn,
  formatConvertedNumber,
  LEGACY_BASE_QUANTITIES,
  legacyQtoMatchesEntityType,
  resolveExplicitTargetColumn,
  resolveQuantityCore,
  type ColumnUnitTracker,
  type CsvQuantityKind,
  type CsvTargetUnits,
} from './export-csv-units.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

export interface ExportCsvQuantityColumnsOptions {
  nameIncludes?: string[];
  maxColumns?: number;
  includeOpeningDimensions?: boolean;
}

export interface PlannedQuantityColumn {
  readonly key: string;
  readonly setName: string;
  readonly quantityName: string;
  readonly kind: CsvQuantityKind;
  readonly unitSymbol: string;
  readonly unitSiScale: number | undefined;
  header: string;
}

export interface PlannedRowInput {
  readonly data: EntityData;
  readonly entityUnits: ProjectUnitsData | null;
  readonly qsets: QuantitySetData[];
  omittedForEntity: Set<QuantityData> | null;
  omittedOpenings: Set<string> | null;
  attrs: EntityAttributeData[] | null;
  readonly getAttrs: () => EntityAttributeData[];
}

export interface QuantityColumnPlanResult {
  readonly columns: PlannedQuantityColumn[];
  readonly truncatedHeaders: string[];
  /** Explicit `options.columns` indices bound directly to a planned entry by exact header. */
  readonly explicitBindings: Map<number, PlannedQuantityColumn>;
}

export function validateQuantityColumnsOptions(
  opts: ExportCsvQuantityColumnsOptions,
  targetUnits: CsvTargetUnits | undefined,
): void {
  if (!targetUnits) {
    throw new Error('ExportCsvOptions.quantityColumns requires targetUnits.');
  }
  if (opts.maxColumns !== undefined) {
    if (typeof opts.maxColumns !== 'number' || !Number.isFinite(opts.maxColumns) || !Number.isInteger(opts.maxColumns) || opts.maxColumns < 0) {
      throw new RangeError('ExportCsvOptions.quantityColumns.maxColumns must be a finite non-negative integer.');
    }
  }
}

function formatScaleLabel(kind: CsvQuantityKind, siScale: number): string {
  const num = formatConvertedNumber(siScale);
  if (kind === 'weight') return `${num} kg`;
  if (kind === 'time') return `${num} s`;
  if (kind === 'length') return `${num} m`;
  if (kind === 'area') return `${num} m²`;
  if (kind === 'volume') return `${num} m³`;
  return `scale ${num}`;
}

function groupByHeader(entries: readonly PlannedQuantityColumn[]): Map<string, PlannedQuantityColumn[]> {
  const groups = new Map<string, PlannedQuantityColumn[]>();
  for (const e of entries) {
    const list = groups.get(e.header);
    if (list) list.push(e);
    else groups.set(e.header, [e]);
  }
  return groups;
}

function assignDisambiguatedHeaders(entries: PlannedQuantityColumn[]): void {
  const pathPrefix = new Map<PlannedQuantityColumn, string>();
  for (const e of entries) {
    const prefix = `${e.setName}.${e.quantityName}`;
    pathPrefix.set(e, prefix);
    e.header = e.unitSymbol ? `${prefix} (${e.unitSymbol})` : prefix;
  }

  // Pass 1: preserve distinct `(setName, quantityName)` boundaries when dotted names collide
  // (for example `(Qto_A.B, Width)` vs `(Qto_A, B.Width)` -> `[Qto_A.B].Width (m)` vs `[Qto_A].B.Width (m)`).
  for (const group of groupByHeader(entries).values()) {
    if (group.length <= 1) continue;
    const distinctPaths = new Set(group.map((e) => `${e.setName}\0${e.quantityName}`));
    if (distinctPaths.size > 1) {
      for (const e of group) {
        const prefix = `[${e.setName}].${e.quantityName}`;
        pathPrefix.set(e, prefix);
        e.header = e.unitSymbol ? `${prefix} (${e.unitSymbol})` : prefix;
      }
    }
  }

  // Pass 2: disambiguate remaining collisions by SI scale (e.g. `ton, 907.18474 kg` vs `ton, 1000 kg`) or kind.
  for (const group of groupByHeader(entries).values()) {
    if (group.length <= 1) continue;
    for (const e of group) {
      const prefix = pathPrefix.get(e)!;
      if (e.unitSymbol !== '' && e.unitSiScale !== undefined) {
        e.header = `${prefix} (${e.unitSymbol}, ${formatScaleLabel(e.kind, e.unitSiScale)})`;
      } else if (e.unitSymbol !== '') {
        e.header = `${prefix} (${e.unitSymbol}, ${e.kind})`;
      } else {
        e.header = `${prefix} (${e.kind})`;
      }
    }
  }

  // Pass 3: final guarantee that distinct `(set, quantity, kind, unit, scale)` entries never share one header.
  for (const group of groupByHeader(entries).values()) {
    if (group.length <= 1) continue;
    for (const e of group) {
      e.header = e.header.endsWith(')') ? `${e.header.slice(0, -1)}, ${e.kind})` : `${e.header} (${e.kind})`;
    }
  }
}

function openingQtoSetForType(type: string): string | null {
  if (type === 'IfcDoor' || type === 'IfcDoorStandardCase') return 'Qto_DoorBaseQuantities';
  if (type === 'IfcWindow' || type === 'IfcWindowStandardCase') return 'Qto_WindowBaseQuantities';
  return null;
}

function markOmittedOpening(input: PlannedRowInput, attrName: string, recordOmitted: () => void): void {
  input.omittedOpenings ??= new Set<string>();
  if (!input.omittedOpenings.has(attrName)) {
    input.omittedOpenings.add(attrName);
    recordOmitted();
  }
}

/** Check whether `qsets` already supplies `qtyName` (exact set first, then class-matched IFC2X3 `BaseQuantities`). */
function hasNamedQuantity(qsets: readonly QuantitySetData[], entityType: string, setName: string, qtyName: string): boolean {
  const allowLegacy = legacyQtoMatchesEntityType(setName, entityType);
  for (const qset of qsets) {
    if (qset.name !== setName && (!allowLegacy || qset.name !== LEGACY_BASE_QUANTITIES)) continue;
    for (const q of qset.quantities) {
      if (q.name === qtyName && Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) !== true && q.value != null && Number.isFinite(q.value)) return true;
    }
  }
  return false;
}

/** Scan every exported row once to build the deterministic quantity column plan and count unreadable values. */
export function buildQuantityColumnPlan(
  rowInputs: readonly PlannedRowInput[],
  explicitColumns: readonly string[],
  targetUnits: CsvTargetUnits,
  opts: ExportCsvQuantityColumnsOptions,
  recordOmitted: () => void,
): QuantityColumnPlanResult {
  const lowerIncludes = opts.nameIncludes?.length ? opts.nameIncludes.map((k) => k.toLowerCase()) : null;
  const matchesFilter = (name: string): boolean => !lowerIncludes || lowerIncludes.some((k) => name.toLowerCase().includes(k));

  const planMap = new Map<string, PlannedQuantityColumn>();
  const register = (setName: string, quantityName: string, kind: CsvQuantityKind, unitSymbol: string, unitSiScale: number | undefined): void => {
    const key = `${setName}\0${quantityName}\0${kind}\0${unitSymbol}\0${unitSiScale ?? ''}`;
    if (!planMap.has(key)) {
      planMap.set(key, { key, setName, quantityName, kind, unitSymbol, unitSiScale, header: '' });
    }
  };

  for (const input of rowInputs) {
    for (const qset of input.qsets) {
      for (const q of qset.quantities) {
        if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || q.value == null || !Number.isFinite(q.value) || !matchesFilter(q.name)) continue;
        const resolved = resolveQuantityCore(q, input.entityUnits, targetUnits);
        if (!resolved) {
          input.omittedForEntity ??= new Set<QuantityData>();
          if (!input.omittedForEntity.has(q)) {
            input.omittedForEntity.add(q);
            recordOmitted();
          }
          continue;
        }
        register(qset.name, q.name, resolved.kind, resolved.unitSymbol, resolved.unitSiScale);
      }
    }

    if (opts.includeOpeningDimensions) {
      const qtoSet = openingQtoSetForType(input.data.type);
      if (qtoSet) {
        for (const dimName of ['Width', 'Height'] as const) {
          if (!matchesFilter(dimName) || hasNamedQuantity(input.qsets, input.data.type, qtoSet, dimName)) continue;
          const attrVal = input.getAttrs().find((a) => a.name === `Overall${dimName}`)?.value;
          if (attrVal == null || attrVal === '') continue;
          if (convertOpeningAttr(attrVal, input.entityUnits, targetUnits) === null) {
            markOmittedOpening(input, `Overall${dimName}`, recordOmitted);
            continue;
          }
          register(qtoSet, dimName, 'length', targetUnits.length.symbol, targetUnits.length.siScale);
        }
      }
    }
  }

  const allEntries = Array.from(planMap.values());
  assignDisambiguatedHeaders(allEntries);
  allEntries.sort((a, b) => (a.header < b.header ? -1 : a.header > b.header ? 1 : 0));

  // Bind any explicit column slot whose header matches a planned entry directly to that entry
  // (so disambiguated headers like `GrossWeight (ton, 1000 kg)` write via the structured plan).
  const byHeader = new Map(allEntries.map((e) => [e.header, e]));
  const explicitBindings = new Map<number, PlannedQuantityColumn>();
  const boundEntries = new Set<PlannedQuantityColumn>();
  for (let i = 0; i < explicitColumns.length; i++) {
    const match = byHeader.get(explicitColumns[i]);
    if (match) {
      explicitBindings.set(i, match);
      boundEntries.add(match);
    }
  }

  const deduped = allEntries.filter((e) => !boundEntries.has(e));
  if (opts.maxColumns !== undefined && deduped.length > opts.maxColumns) {
    return {
      columns: deduped.slice(0, opts.maxColumns),
      truncatedHeaders: deduped.slice(opts.maxColumns).map((e) => e.header),
      explicitBindings,
    };
  }
  return { columns: deduped, truncatedHeaders: [], explicitBindings };
}

/** Resolve one cell for a planned column directly by structured `(setName, quantityName, kind, unit, scale)`. */
export function resolvePlannedQuantityCell(
  input: PlannedRowInput,
  col: PlannedQuantityColumn,
  targetUnits: CsvTargetUnits,
  allowOpeningFallback: boolean,
  isExplicitSlot = false,
  recordOmittedOpening?: (attrName: string) => void,
): string {
  const scanSet = (setName: string): { matched: string | null; sawName: boolean } => {
    let sawName = false;
    for (const qset of input.qsets) {
      if (qset.name !== setName) continue;
      for (const q of qset.quantities) {
        if (q.name !== col.quantityName || Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || q.value == null || !Number.isFinite(q.value)) continue;
        sawName = true;
        const resolved = resolveQuantityCore(q, input.entityUnits, targetUnits);
        if (resolved && resolved.kind === col.kind && resolved.unitSymbol === col.unitSymbol && resolved.unitSiScale === col.unitSiScale) {
          return { matched: resolved.text, sawName: true };
        }
      }
    }
    return { matched: null, sawName };
  };

  const exact = scanSet(col.setName);
  if (exact.matched !== null) return exact.matched;
  if (exact.sawName) return '';
  if (isExplicitSlot && legacyQtoMatchesEntityType(col.setName, input.data.type)) {
    const legacy = scanSet(LEGACY_BASE_QUANTITIES);
    if (legacy.matched !== null) return legacy.matched;
    if (legacy.sawName) return '';
  }

  if (!allowOpeningFallback || col.kind !== 'length' || hasNamedQuantity(input.qsets, input.data.type, col.setName, col.quantityName)) {
    return '';
  }
  if (col.quantityName !== 'Width' && col.quantityName !== 'Height') return '';
  const qtoSet = openingQtoSetForType(input.data.type);
  if (!qtoSet || qtoSet !== col.setName) return '';
  const attrName = `Overall${col.quantityName}`;
  const attrVal = input.getAttrs().find((a) => a.name === attrName)?.value;
  if (attrVal == null || attrVal === '') return '';
  const converted = convertOpeningAttr(attrVal, input.entityUnits, targetUnits);
  if (converted === null) {
    recordOmittedOpening?.(attrName);
    return '';
  }
  return converted;
}

export function buildTargetUnitsCsv(
  backend: BimBackend,
  refs: readonly EntityRef[],
  columns: readonly string[],
  targetUnits: CsvTargetUnits,
  qtyPlanOpts: ExportCsvQuantityColumnsOptions | undefined,
  openingDimension: (data: EntityData, col: string, getAttrs: () => EntityAttributeData[]) => unknown,
): { rows: string[][]; omittedUnreadable: number; omittedMixed: number; truncatedHeaders: string[] } {
  const hasDotColumns = columns.some((c) => c.indexOf('.') > 0);
  const columnSet = new Set(columns);
  const modelUnitsById = new Map<string, ProjectUnitsData | null>();
  const getEntityUnits = (ref: EntityRef): ProjectUnitsData | null => {
    if (backend.query.entityUnits) return backend.query.entityUnits(ref);
    if (!modelUnitsById.has(ref.modelId)) {
      modelUnitsById.set(ref.modelId, backend.model?.units?.(ref.modelId) ?? null);
    }
    return modelUnitsById.get(ref.modelId) ?? null;
  };

  let omittedUnreadable = 0;
  const recordOmitted = (): void => { omittedUnreadable++; };
  const rowInputs: Array<PlannedRowInput & { psets: PropertySetData[] | null }> = [];
  for (const ref of refs) {
    const data = backend.query.entityData(ref);
    if (!data) continue;
    const input: PlannedRowInput & { psets: PropertySetData[] | null } = {
      data,
      psets: hasDotColumns ? backend.query.properties(ref) : null,
      entityUnits: getEntityUnits(ref),
      qsets: hasDotColumns || qtyPlanOpts ? backend.query.quantities(ref) : [],
      omittedForEntity: null,
      omittedOpenings: null,
      attrs: null,
      getAttrs: () => input.attrs ??= backend.query.attributes(ref),
    };
    rowInputs.push(input);
  }

  const planResult = qtyPlanOpts
    ? buildQuantityColumnPlan(rowInputs, columns, targetUnits, qtyPlanOpts, recordOmitted)
    : null;
  const plannedCols = planResult?.columns ?? [];
  const headerRow = plannedCols.length > 0 ? [...columns, ...plannedCols.map((c) => c.header)] : [...columns];
  const rows: string[][] = [headerRow];
  const columnUnitTrackers = new Map<number, ColumnUnitTracker>();
  const includeOpenings = Boolean(qtyPlanOpts?.includeOpeningDimensions);

  for (const input of rowInputs) {
    const { data, psets, qsets, entityUnits, getAttrs } = input;
    const rowIdx = rows.length;
    const row: string[] = [];
    const onOmittedOpening = (attrName: string): void => markOmittedOpening(input, attrName, recordOmitted);
    for (let colIdx = 0; colIdx < columns.length; colIdx++) {
      const col = columns[colIdx];
      if (col === 'Name' || col === 'name') { row.push(data.name); continue; }
      if (col === 'Type' || col === 'type') { row.push(data.type); continue; }
      if (col === 'GlobalId' || col === 'globalId') { row.push(data.globalId); continue; }
      if (col === 'Description' || col === 'description') { row.push(data.description); continue; }
      if (col === 'ObjectType' || col === 'objectType') { row.push(data.objectType); continue; }
      if (col.indexOf('.') > 0) {
        const boundPlan = planResult?.explicitBindings.get(colIdx);
        if (boundPlan) {
          const prop = psets ? findExactPropertyByColumn(psets, col) : undefined;
          row.push(prop?.value != null
            ? String(prop.value)
            : resolvePlannedQuantityCell(input, boundPlan, targetUnits, true, true, onOmittedOpening));
          continue;
        }
        input.omittedForEntity ??= new Set<QuantityData>();
        row.push(resolveExplicitTargetColumn(
          col, colIdx, rowIdx, data.type, columnSet, psets, qsets, entityUnits, targetUnits,
          input.omittedForEntity, columnUnitTrackers,
          (basePath) => openingDimension(data, basePath, getAttrs),
          recordOmitted,
          onOmittedOpening,
        ));
      } else {
        row.push('');
      }
    }
    for (const pCol of plannedCols) {
      row.push(resolvePlannedQuantityCell(input, pCol, targetUnits, includeOpenings));
    }
    rows.push(row);
  }

  const omittedMixed = clearMixedUnitColumns(rows, columnUnitTrackers);
  return { rows, omittedUnreadable, omittedMixed, truncatedHeaders: planResult?.truncatedHeaders ?? [] };
}
