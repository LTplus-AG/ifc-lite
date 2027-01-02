/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared quantity unit conversion, lossless `(setName, quantityName)` column
 * matching, opening-dimension conversion, and mixed-unit tracking for
 * `bim.export.csv(refs, { targetUnits, quantityColumns, onWarnings })`.
 */

import type { ProjectUnitsData, PropertyData, PropertySetData, QuantityData, QuantitySetData } from '../types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

export type CsvUnitDim = 'length' | 'area' | 'volume';
export type CsvQuantityKind = CsvUnitDim | 'count' | 'weight' | 'time' | 'number' | 'other';

export interface CsvTargetUnit {
  symbol: string;
  siScale: number;
}

export interface CsvTargetUnits {
  length: CsvTargetUnit;
  area: CsvTargetUnit;
  volume: CsvTargetUnit;
}

export interface ResolvedQuantitySpec {
  readonly kind: CsvQuantityKind;
  readonly unitSymbol: string;
  readonly unitSiScale: number | undefined;
  readonly text: string;
  readonly unitKey: string;
}

export function isUnitDim(kind: CsvQuantityKind): kind is CsvUnitDim {
  return kind === 'length' || kind === 'area' || kind === 'volume';
}

const KIND_BY_TYPE: readonly CsvQuantityKind[] = ['length', 'area', 'volume', 'count', 'weight', 'time', 'number'];

export function csvQuantityKind(q: QuantityData): CsvQuantityKind {
  if (q.type !== undefined) return KIND_BY_TYPE[q.type] ?? 'other';
  const lower = q.name.toLowerCase();
  if (lower.includes('area')) return 'area';
  if (lower.includes('volume')) return 'volume';
  if (lower.includes('length') || lower.includes('width') || lower.includes('height') || lower.includes('perimeter')) return 'length';
  return 'other';
}

export function formatConvertedNumber(value: number): string {
  return String(Number(value.toPrecision(12)));
}

function isTargetDimSymbol(symbol: string, targetUnits: CsvTargetUnits): boolean {
  return symbol === targetUnits.length.symbol
    || symbol === targetUnits.area.symbol
    || symbol === targetUnits.volume.symbol;
}

/** Single conversion core shared by both explicit columns and host-planned `quantityColumns`. */
export function resolveQuantityCore(
  q: QuantityData,
  entityUnits: ProjectUnitsData | null,
  targetUnits: CsvTargetUnits,
): ResolvedQuantitySpec | null {
  if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || q.value == null || !Number.isFinite(q.value) || q.explicitUnitUnresolved) return null;
  const kind = csvQuantityKind(q);

  if (isUnitDim(kind)) {
    let sourceScale: number;
    if (q.explicitUnitSiScale !== undefined) {
      sourceScale = q.explicitUnitSiScale;
    } else if (q.explicitUnit !== undefined && q.explicitUnit !== '') {
      return null;
    } else {
      const projectUnit = entityUnits?.[kind];
      if (!projectUnit || projectUnit.unresolved) return null;
      sourceScale = projectUnit.siScale;
    }
    const target = targetUnits[kind];
    if (!Number.isFinite(sourceScale) || sourceScale <= 0 || !Number.isFinite(target.siScale) || target.siScale <= 0) {
      return null;
    }
    return {
      kind,
      unitSymbol: target.symbol,
      unitSiScale: target.siScale,
      text: formatConvertedNumber(q.value * (sourceScale / target.siScale)),
      unitKey: `${kind}:${target.symbol}|${target.siScale}`,
    };
  }

  if (kind === 'weight' || kind === 'time') {
    if (
      q.explicitUnit === undefined
      || q.explicitUnitSiScale === undefined
      || !Number.isFinite(q.explicitUnitSiScale)
      || q.explicitUnitSiScale <= 0
    ) {
      return null;
    }
    return {
      kind,
      unitSymbol: q.explicitUnit,
      unitSiScale: q.explicitUnitSiScale,
      text: formatConvertedNumber(q.value),
      unitKey: `${kind}:${q.explicitUnit}|${q.explicitUnitSiScale}`,
    };
  }

  if (q.explicitUnitSiScale !== undefined && (!Number.isFinite(q.explicitUnitSiScale) || q.explicitUnitSiScale <= 0)) {
    return null;
  }
  const unit = q.explicitUnit ?? '';
  return {
    kind,
    unitSymbol: unit,
    unitSiScale: q.explicitUnitSiScale,
    text: formatConvertedNumber(q.value),
    unitKey: `${kind}:${unit}|${q.explicitUnitSiScale ?? ''}`,
  };
}

/** Exact property lookup by real `(pset.name, prop.name)` (supports dotted set names and parenthesized property names). */
export function findExactPropertyByColumn(
  psets: readonly PropertySetData[],
  column: string,
): PropertyData | undefined {
  for (const pset of psets) {
    const prefixLen = pset.name.length;
    if (column.length <= prefixLen + 1 || column.charCodeAt(prefixLen) !== 46 || !column.startsWith(pset.name)) continue;
    const propName = column.slice(prefixLen + 1);
    const prop = pset.properties.find((p) => p.name === propName);
    if (prop) return prop;
  }
  return undefined;
}

export const LEGACY_BASE_QUANTITIES = 'BaseQuantities';
const LEGACY_BASE_QTO_CLASS = /^Qto_([A-Za-z0-9]+)BaseQuantities$/;
const LEGACY_BASE_QTO_PREFIX = /^(Qto_[A-Za-z0-9]+BaseQuantities)\./;
const LEGACY_QTO_SUBCLASSES: Readonly<Record<string, readonly string[]>> = {
  ReinforcingElement: ['ReinforcingBar', 'ReinforcingMesh', 'Tendon', 'TendonAnchor', 'TendonConduit'],
  OpeningElement: ['Opening'],
  FlowSegment: ['PipeSegment', 'DuctSegment', 'CableSegment', 'CableCarrierSegment'],
  FlowFitting: ['PipeFitting', 'DuctFitting', 'CableFitting', 'CableCarrierFitting', 'JunctionBox'],
  FlowMovingDevice: ['Compressor', 'Fan', 'Pump'],
  FlowStorageDevice: ['ElectricFlowStorageDevice', 'Tank'],
  FlowTreatmentDevice: ['DuctSilencer', 'Filter', 'Interceptor'],
  FlowController: ['AirTerminalBox', 'Damper', 'DistributionBoard', 'ElectricDistributionBoard', 'ElectricTimeControl', 'FlowMeter', 'ProtectiveDevice', 'SwitchingDevice', 'Valve'],
  FlowTerminal: ['AirTerminal', 'AudioVisualAppliance', 'CommunicationsAppliance', 'ElectricAppliance', 'FireSuppressionTerminal', 'Lamp', 'LightFixture', 'MedicalDevice', 'Outlet', 'SanitaryTerminal', 'SpaceHeater', 'StackTerminal', 'WasteTerminal'],
  EnergyConversionDevice: ['AirToAirHeatRecovery', 'Boiler', 'Burner', 'Chiller', 'Coil', 'Condenser', 'CooledBeam', 'CoolingTower', 'ElectricGenerator', 'ElectricMotor', 'Engine', 'EvaporativeCooler', 'Evaporator', 'HeatExchanger', 'Humidifier', 'MotorConnection', 'SolarDevice', 'Transformer', 'TubeBundle', 'UnitaryEquipment'],
  DistributionControlElement: ['Actuator', 'Alarm', 'Controller', 'FlowInstrument', 'ProtectiveDeviceTrippingUnit', 'Sensor', 'UnitaryControlElement'],
};

/** Gate IFC2X3 `BaseQuantities` fallback to the matching entity class, Type/Style, and IFC2X3/IFC4 parent-child classes. */
export function legacyQtoMatchesEntityType(setName: string, entityType: string): boolean {
  const m = LEGACY_BASE_QTO_CLASS.exec(setName);
  if (!m || !entityType.startsWith('Ifc')) return false;
  const qtoClass = m[1];
  const baseClass = entityType.slice(3).replace(/(?:StandardCase|ElementedCase|Type|Style)$/, '');
  return qtoClass === baseClass
    || Boolean(LEGACY_QTO_SUBCLASSES[qtoClass]?.includes(baseClass))
    || Boolean(LEGACY_QTO_SUBCLASSES[baseClass]?.includes(qtoClass));
}

function matchQuantityRest(
  rest: string,
  quantityName: string,
): { matched: true; expectedUnit: string | undefined } | { matched: false } {
  if (rest === quantityName) return { matched: true, expectedUnit: undefined };
  const nameLen = quantityName.length;
  if (
    rest.length > nameLen + 3
    && rest.startsWith(quantityName)
    && rest.charCodeAt(nameLen) === 32
    && rest.charCodeAt(nameLen + 1) === 40
    && rest.charCodeAt(rest.length - 1) === 41
  ) {
    return { matched: true, expectedUnit: rest.slice(nameLen + 2, -1) };
  }
  return { matched: false };
}

export type CsvQuantityResolution =
  | { status: 'matched'; text: string; unitKey: string }
  | { status: 'unreadable' }
  | { status: 'skipped' }
  | { status: 'absent' };

function scanQuantitiesForColumn(
  qset: QuantitySetData,
  columnSetName: string,
  rest: string,
  allColumns: ReadonlySet<string>,
  entityUnits: ProjectUnitsData | null,
  targetUnits: CsvTargetUnits,
  omittedForEntity: Set<QuantityData>,
  recordOmitted: () => void,
): CsvQuantityResolution {
  let sawUnreadable = false;
  let sawSkipped = false;
  for (const q of qset.quantities) {
    if (Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) === true || q.value == null || !Number.isFinite(q.value)) continue;
    const colMatch = matchQuantityRest(rest, q.name);
    if (!colMatch.matched) continue;
    const { expectedUnit } = colMatch;
    const kind = csvQuantityKind(q);

    if (isUnitDim(kind)) {
      const target = targetUnits[kind];
      if (expectedUnit !== undefined && target.symbol !== expectedUnit) { sawSkipped = true; continue; }
      if (expectedUnit === undefined && allColumns.has(`${columnSetName}.${q.name} (${target.symbol})`)) { sawSkipped = true; continue; }
    } else if (kind === 'weight' || kind === 'time') {
      if (expectedUnit !== undefined) {
        if (q.explicitUnit !== undefined && q.explicitUnit !== expectedUnit) { sawSkipped = true; continue; }
        if (q.explicitUnit === undefined && isTargetDimSymbol(expectedUnit, targetUnits)) { sawSkipped = true; continue; }
      } else if (q.explicitUnit !== undefined && allColumns.has(`${columnSetName}.${q.name} (${q.explicitUnit})`)) {
        sawSkipped = true;
        continue;
      }
    } else {
      if (expectedUnit !== undefined) {
        if (q.explicitUnit !== undefined && q.explicitUnit !== expectedUnit) { sawSkipped = true; continue; }
        if (q.explicitUnit === undefined && !q.explicitUnitUnresolved) { sawSkipped = true; continue; }
        if (q.explicitUnit === undefined && isTargetDimSymbol(expectedUnit, targetUnits)) { sawSkipped = true; continue; }
      } else if (q.explicitUnit !== undefined && q.explicitUnit !== '' && allColumns.has(`${columnSetName}.${q.name} (${q.explicitUnit})`)) {
        sawSkipped = true;
        continue;
      }
    }

    const resolved = resolveQuantityCore(q, entityUnits, targetUnits);
    if (!resolved) {
      if (!omittedForEntity.has(q)) {
        omittedForEntity.add(q);
        recordOmitted();
      }
      sawUnreadable = true;
      continue;
    }
    return { status: 'matched', text: resolved.text, unitKey: resolved.unitKey };
  }
  return sawUnreadable ? { status: 'unreadable' } : sawSkipped ? { status: 'skipped' } : { status: 'absent' };
}

export function resolveConvertedQuantityCell(
  qsets: readonly QuantitySetData[], entityType: string, column: string, allColumns: ReadonlySet<string>,
  entityUnits: ProjectUnitsData | null, targetUnits: CsvTargetUnits, omittedForEntity: Set<QuantityData>, recordOmitted: () => void,
): CsvQuantityResolution {
  let sawUnreadable = false;
  let sawSkipped = false;
  for (const qset of qsets) {
    const setLen = qset.name.length;
    if (column.length <= setLen + 1 || column.charCodeAt(setLen) !== 46 || !column.startsWith(qset.name)) continue;
    const hit = scanQuantitiesForColumn(
      qset, qset.name, column.slice(setLen + 1), allColumns, entityUnits, targetUnits, omittedForEntity, recordOmitted,
    );
    if (hit.status === 'matched') return hit;
    if (hit.status === 'unreadable') sawUnreadable = true;
    else if (hit.status === 'skipped') sawSkipped = true;
  }
  if (sawUnreadable) return { status: 'unreadable' };
  if (sawSkipped) return { status: 'skipped' };

  const legacyMatch = LEGACY_BASE_QTO_PREFIX.exec(column);
  if (legacyMatch && legacyQtoMatchesEntityType(legacyMatch[1], entityType)) {
    const qtoName = legacyMatch[1];
    const rest = column.slice(qtoName.length + 1);
    for (const qset of qsets) {
      if (qset.name !== LEGACY_BASE_QUANTITIES) continue;
      const hit = scanQuantitiesForColumn(
        qset, qtoName, rest, allColumns, entityUnits, targetUnits, omittedForEntity, recordOmitted,
      );
      if (hit.status === 'matched') return hit;
      if (hit.status === 'unreadable') sawUnreadable = true;
      else if (hit.status === 'skipped') sawSkipped = true;
    }
  }
  return sawUnreadable ? { status: 'unreadable' } : sawSkipped ? { status: 'skipped' } : { status: 'absent' };
}

const OPENING_COL_RE = /^(Qto_(?:Door|Window)BaseQuantities\.(Width|Height))(?: \((.+)\))?$/;

/** Convert a numeric opening attribute using entity/project length units, or return `null` if invalid/unreadable. */
export function convertOpeningAttr(
  attrVal: unknown,
  entityUnits: ProjectUnitsData | null,
  targetUnits: CsvTargetUnits,
): string | null {
  const lengthUnit = entityUnits?.length;
  const target = targetUnits.length;
  if (
    typeof attrVal !== 'number' || !Number.isFinite(attrVal)
    || !lengthUnit || lengthUnit.unresolved
    || !Number.isFinite(lengthUnit.siScale) || lengthUnit.siScale <= 0
    || !Number.isFinite(target.siScale) || target.siScale <= 0
  ) {
    return null;
  }
  return formatConvertedNumber(attrVal * (lengthUnit.siScale / target.siScale));
}

/** Convert a door/window `OverallWidth`/`OverallHeight` fallback; refuses non-numeric values (e.g. text `'900'`). */
export function resolveConvertedOpeningDimension(
  rawValue: unknown,
  expectedUnit: string | undefined,
  entityUnits: ProjectUnitsData | null,
  targetUnits: CsvTargetUnits,
  recordOmitted: () => void,
): CsvQuantityResolution {
  if (rawValue == null || rawValue === '') return { status: 'absent' };
  const target = targetUnits.length;
  if (expectedUnit !== undefined && target.symbol !== expectedUnit) return { status: 'absent' };
  const converted = convertOpeningAttr(rawValue, entityUnits, targetUnits);
  if (converted === null) {
    recordOmitted();
    return { status: 'unreadable' };
  }
  return { status: 'matched', text: converted, unitKey: `length:${target.symbol}|${target.siScale}` };
}

export interface ColumnUnitTracker {
  unitKey: string;
  mixed: boolean;
  rowIndices: number[];
}

function trackColumnUnit(trackers: Map<number, ColumnUnitTracker>, colIdx: number, rowIdx: number, unitKey: string): void {
  const tracker = trackers.get(colIdx);
  if (!tracker) { trackers.set(colIdx, { unitKey, mixed: false, rowIndices: [rowIdx] }); return; }
  tracker.rowIndices.push(rowIdx);
  if (tracker.unitKey !== unitKey) tracker.mixed = true;
}

/** Blank all rows in any explicit column whose matched cells disagreed in kind, unit symbol, or SI scale. */
export function clearMixedUnitColumns(
  rows: string[][],
  trackers: ReadonlyMap<number, ColumnUnitTracker>,
): number {
  let omittedMixed = 0;
  for (const [colIdx, tracker] of trackers) {
    if (!tracker.mixed) continue;
    for (const rIdx of tracker.rowIndices) {
      rows[rIdx][colIdx] = '';
      omittedMixed++;
    }
  }
  return omittedMixed;
}

/** Resolve one explicit dot column under `targetUnits` (exact property, quantity, or opening dimension). */
export function resolveExplicitTargetColumn(
  col: string, colIdx: number, rowIdx: number, entityType: string, columnSet: ReadonlySet<string>,
  psets: readonly PropertySetData[] | null, qsets: readonly QuantitySetData[], entityUnits: ProjectUnitsData | null,
  targetUnits: CsvTargetUnits, omittedForEntity: Set<QuantityData>, trackers: Map<number, ColumnUnitTracker>,
  getOpeningDimension: (basePath: string) => unknown, recordOmitted: () => void, recordOmittedOpening: (attrName: string) => void,
): string {
  if (psets) {
    const prop = findExactPropertyByColumn(psets, col);
    if (prop?.value != null) return String(prop.value);
  }
  const resolved = resolveConvertedQuantityCell(
    qsets, entityType, col, columnSet, entityUnits, targetUnits, omittedForEntity, recordOmitted,
  );
  if (resolved.status === 'matched') {
    trackColumnUnit(trackers, colIdx, rowIdx, resolved.unitKey);
    return resolved.text;
  }
  if (resolved.status === 'unreadable' || resolved.status === 'skipped') return '';
  const openingMatch = OPENING_COL_RE.exec(col);
  if (!openingMatch) return '';
  const resolvedDim = resolveConvertedOpeningDimension(
    getOpeningDimension(openingMatch[1]),
    openingMatch[3],
    entityUnits,
    targetUnits,
    () => recordOmittedOpening(`Overall${openingMatch[2]}`),
  );
  if (resolvedDim.status === 'matched') {
    trackColumnUnit(trackers, colIdx, rowIdx, resolvedDim.unitKey);
    return resolvedDim.text;
  }
  return '';
}
