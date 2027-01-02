/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure element grouping, model-quantity aggregation, illustrative example
 * rates, and decimal preview calculation for starting a cost estimate from a
 * loaded IFC model.
 *
 * Quantities come strictly from the model (occurrence quantities with type
 * fallback, respecting pending edits in `MutablePropertyView`, converted to
 * canonical SI via `entityUnitContexts`). Missing quantities stay `null` —
 * never coerced to `0` and never silently estimated from geometry.
 */

import { QuantityType, RelationshipType } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractQuantitiesOnDemand,
  extractTypeQuantitiesOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { aggregateQuantitiesFromQsets } from '@/components/viewer/properties/material-total-quantities';
import { effectiveQuantitySets } from '@/components/viewer/properties/effectiveSets';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { effectiveScheduleGroups } from '@/lib/effective-spatial-groups';
import { isPhysicalObjectClass } from '@/lib/ifc-class-roles';
import { entityUnitContexts } from '@/lib/units/entity-project-units';
import { addDecimalStrings } from './decimal-sum';
import {
  preferredBasisForClass,
  type CostGroupingMode,
  type CostQuantityBasis,
} from './cost-estimate-rates';

export {
  basisUnitSymbol,
  COMMON_CURRENCIES,
  COST_QUANTITY_BASES,
  exampleRateForClass,
  preferredBasisForClass,
  type CostGroupingMode,
  type CostQuantityBasis,
} from './cost-estimate-rates';

export interface CostQuantitySummary {
  /** Sum in canonical SI (`m²`, `m³`, `m`) or item count; `null` when no element in the group carries this quantity. */
  value: number | null;
  /** Elements in this group that contributed a finite non-negative quantity. */
  measuredCount: number;
  /** Elements in this group missing this quantity. */
  missingCount: number;
}

export interface CostElementGroup {
  /** Stable key (`IfcWall` or `storey:<id>:IfcWall`). */
  key: string;
  ifcClass: string;
  storeyId?: number;
  storeyName?: string;
  storeyElevation?: number;
  elementIds: number[];
  elementCount: number;
  quantities: Record<CostQuantityBasis, CostQuantitySummary>;
  /** Preferred basis that has real data on this group (falls back to `'count'`). */
  defaultBasis: CostQuantityBasis;
}

export interface CostRowDraft {
  basis: CostQuantityBasis;
  /** Raw user text in the unit-rate input; blank means unpriced. */
  rateText: string;
}

export interface CostRowPreview {
  group: CostElementGroup;
  basis: CostQuantityBasis;
  quantity: CostQuantitySummary;
  rate: number | null;
  rateInvalid: boolean;
  /** Exact decimal string when both quantity and rate are present; otherwise `null`. */
  total: string | null;
  priced: boolean;
}

export interface CostEstimatePreview {
  rows: CostRowPreview[];
  pricedRowCount: number;
  pricedElementCount: number;
  unpricedRowCount: number;
  missingQuantityRowCount: number;
  /** Exact decimal grand total across priced rows, or `null` when no row is priced. */
  grandTotal: string | null;
}

const LENGTH_CANDIDATES = new Map<string, number>([
  ['netlength', 0],
  ['grosslength', 1],
  ['length', 2],
  ['perimeter', 3],
]);

function extractLengthFromQsets(
  qsets: ReadonlyArray<{ quantities: ReadonlyArray<{ name: string; type: number; value: number }> }>,
): number | undefined {
  let bestRank = Number.POSITIVE_INFINITY;
  let bestValue: number | undefined;
  for (const qset of qsets) {
    for (const q of qset.quantities) {
      if (q.type !== QuantityType.Length || !Number.isFinite(q.value) || q.value < 0) continue;
      const rank = LENGTH_CANDIDATES.get(q.name.toLowerCase());
      if (rank !== undefined && rank <= bestRank) {
        bestRank = rank;
        bestValue = q.value;
      }
    }
  }
  return bestValue;
}

function makeQuantityReader(store: IfcDataStore, view?: MutablePropertyView | null) {
  const baseSets = (id: number) => extractQuantitiesOnDemand(store, id);
  const typeCache = new Map<number, ReadonlyArray<{ quantities: ReadonlyArray<{ name: string; type: number; value: number }> }>>();
  const typeQsetsFor = (entityId: number) => {
    if (!store.relationships) return [];
    const typeIds = store.relationships.getRelated(entityId, RelationshipType.DefinesByType, 'inverse');
    if (typeIds.length === 0) return [];
    const typeId = typeIds[0];
    let cached = typeCache.get(typeId);
    if (!cached) {
      cached = extractTypeQuantitiesOnDemand(store, entityId)?.quantities ?? [];
      typeCache.set(typeId, cached);
    }
    return cached;
  };
  return (entityId: number) => {
    const own = effectiveQuantitySets(view, entityId, baseSets);
    if (own.some(set => set.quantities.length > 0)) return own;
    return typeQsetsFor(entityId);
  };
}

function resolveStoreyMetadata(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): { storeyByElement: Map<number, { id: number; name: string; elevation: number }>; hasStoreys: boolean } {
  const storeyByElement = new Map<number, { id: number; name: string; elevation: number }>();
  const hierarchy = store.spatialHierarchy;
  if (!hierarchy) return { storeyByElement, hasStoreys: false };
  const activeView = view?.hasPendingChanges() ? view : undefined;
  const reader = activeView ? createElementFieldReader(store, activeView) : undefined;
  // @raw-entity-enumeration-ok activeView branch uses effectiveScheduleGroups; source map only when no edits are pending
  const byStorey = activeView ? effectiveScheduleGroups(store, activeView, 'IfcBuildingStorey') : hierarchy.byStorey;
  const scale = store.lengthUnitScale ?? 1;
  for (const [storeyId, elementIds] of byStorey) {
    const rawName = reader
      ? reader.read(storeyId, { kind: 'attribute', attributeName: 'Name', valueKind: 'category' })
      : store.entities?.getName?.(storeyId);
    const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : `Storey #${storeyId}`;
    const editedElev = activeView?.getAttributeMutationsForEntity(storeyId).find(m => m.name === 'Elevation')?.value;
    const elevation = editedElev !== undefined && editedElev !== null && Number.isFinite(Number(editedElev))
      ? Number(editedElev) * scale
      : (hierarchy.storeyElevations?.get(storeyId) ?? 0);
    const meta = { id: storeyId, name, elevation };
    for (const id of elementIds) storeyByElement.set(id, meta);
  }
  return { storeyByElement, hasStoreys: byStorey.size > 0 };
}

function buildGroup(
  key: string,
  ifcClass: string,
  elementIds: number[],
  readQsets: (id: number) => ReadonlyArray<{ quantities: ReadonlyArray<{ name: string; type: number; value: number }> }>,
  unitContexts: ReturnType<typeof entityUnitContexts>,
  storey?: { id: number; name: string; elevation: number },
): CostElementGroup {
  let areaSum = 0; let areaCount = 0;
  let volumeSum = 0; let volumeCount = 0;
  let lengthSum = 0; let lengthCount = 0;

  for (const id of elementIds) {
    const qsets = readQsets(id);
    if (qsets.length === 0) continue;
    const units = unitContexts.of(id);
    const projectUnits = units.status === 'unavailable' ? null : units.value;
    const areaUnit = projectUnits?.unitForType('AREAUNIT', 'm²') ?? null;
    const volumeUnit = projectUnits?.unitForType('VOLUMEUNIT', 'm³') ?? null;
    const lengthUnit = projectUnits?.unitForType('LENGTHUNIT', 'm') ?? null;

    const { area, volume } = aggregateQuantitiesFromQsets(qsets);
    const length = extractLengthFromQsets(qsets);

    if (area !== undefined && Number.isFinite(area) && area >= 0 && areaUnit) {
      areaSum += area * areaUnit.siScale;
      areaCount += 1;
    }
    if (volume !== undefined && Number.isFinite(volume) && volume >= 0 && volumeUnit) {
      volumeSum += volume * volumeUnit.siScale;
      volumeCount += 1;
    }
    if (length !== undefined && Number.isFinite(length) && length >= 0 && lengthUnit) {
      lengthSum += length * lengthUnit.siScale;
      lengthCount += 1;
    }
  }

  const total = elementIds.length;
  const quantities: Record<CostQuantityBasis, CostQuantitySummary> = {
    count: { value: total, measuredCount: total, missingCount: 0 },
    area: { value: areaCount > 0 ? roundQuantity(areaSum) : null, measuredCount: areaCount, missingCount: total - areaCount },
    volume: { value: volumeCount > 0 ? roundQuantity(volumeSum) : null, measuredCount: volumeCount, missingCount: total - volumeCount },
    length: { value: lengthCount > 0 ? roundQuantity(lengthSum) : null, measuredCount: lengthCount, missingCount: total - lengthCount },
  };

  const preferred = preferredBasisForClass(ifcClass);
  const defaultBasis = quantities[preferred].value !== null ? preferred : 'count';

  return {
    key,
    ifcClass,
    ...(storey ? { storeyId: storey.id, storeyName: storey.name, storeyElevation: storey.elevation } : {}),
    elementIds,
    elementCount: total,
    quantities,
    defaultBasis,
  };
}

function roundQuantity(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Group physical building elements in `store` (with live session edits in
 * `view`) by IFC class or by storey + IFC class, summing real model quantities.
 */
export function collectCostElementGroups(
  store: IfcDataStore | null | undefined,
  view: MutablePropertyView | null | undefined,
  grouping: CostGroupingMode = 'class',
): { groups: CostElementGroup[]; hasStoreys: boolean; hasAnyPhysicalQuantity: boolean } {
  if (!store) return { groups: [], hasStoreys: false, hasAnyPhysicalQuantity: false };
  const { storeyByElement, hasStoreys } = resolveStoreyMetadata(store, view);
  const buckets = new Map<string, {
    ifcClass: string;
    storey?: { id: number; name: string; elevation: number };
    elementIds: number[];
  }>();

  for (const { expressId, type } of iterateEffectiveEntityIds(store, view)) {
    if (!isPhysicalObjectClass(type)) continue;
    const ifcClass = canonicalEntityType(type);
    const storey = grouping === 'storey-class' ? storeyByElement.get(expressId) : undefined;
    const key = grouping === 'storey-class'
      ? `${storey ? `storey:${storey.id}` : 'storey:unassigned'}:${ifcClass}`
      : ifcClass;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { ifcClass, storey, elementIds: [] };
      buckets.set(key, bucket);
    }
    bucket.elementIds.push(expressId);
  }

  const readQsets = makeQuantityReader(store, view);
  const unitContexts = entityUnitContexts(store, view);
  const groups: CostElementGroup[] = [];
  for (const [key, bucket] of buckets) {
    bucket.elementIds.sort((a, b) => a - b);
    groups.push(buildGroup(key, bucket.ifcClass, bucket.elementIds, readQsets, unitContexts, bucket.storey));
  }

  groups.sort((a, b) => {
    if (grouping === 'storey-class') {
      const aAssigned = a.storeyId !== undefined;
      const bAssigned = b.storeyId !== undefined;
      if (aAssigned !== bAssigned) return aAssigned ? -1 : 1;
      if (aAssigned && bAssigned) {
        const elevDiff = (a.storeyElevation ?? 0) - (b.storeyElevation ?? 0);
        if (Math.abs(elevDiff) > 1e-6) return elevDiff;
        const nameDiff = (a.storeyName ?? '').localeCompare(b.storeyName ?? '');
        if (nameDiff !== 0) return nameDiff;
      }
    }
    const countDiff = b.elementCount - a.elementCount;
    if (countDiff !== 0) return countDiff;
    return a.ifcClass.localeCompare(b.ifcClass);
  });

  const hasAnyPhysicalQuantity = groups.some(
    g => g.quantities.area.value !== null || g.quantities.volume.value !== null || g.quantities.length.value !== null,
  );
  return { groups, hasStoreys, hasAnyPhysicalQuantity };
}

/** Parse a user-typed non-negative finite rate. Blank string returns `null`. */
export function parseRateInput(raw: string): { value: number | null; invalid: boolean } {
  const trimmed = raw.trim().replace(',', '.');
  if (trimmed === '') return { value: null, invalid: false };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return { value: null, invalid: true };
  return { value: parsed, invalid: false };
}

/** Exact decimal multiplication of two finite non-negative JS numbers as string. */
function multiplyDecimals(a: number, b: number): string {
  const toInt = (n: number): { value: bigint; scale: number } => {
    const text = n.toFixed(6).replace(/\.?0+$/, '');
    const dot = text.indexOf('.');
    if (dot === -1) return { value: BigInt(text), scale: 0 };
    return { value: BigInt(text.slice(0, dot) + text.slice(dot + 1)), scale: text.length - dot - 1 };
  };
  const left = toInt(a);
  const right = toInt(b);
  const product = left.value * right.value;
  const scale = left.scale + right.scale;
  const digits = product.toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale > 0 ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  return fraction ? `${whole}.${fraction}` : whole;
}

/** Compute live per-row totals and grand total without floating-point drift. */
export function computeEstimatePreview(
  groups: readonly CostElementGroup[],
  drafts: Readonly<Record<string, CostRowDraft>>,
): CostEstimatePreview {
  const rows: CostRowPreview[] = [];
  let pricedRowCount = 0;
  let pricedElementCount = 0;
  let unpricedRowCount = 0;
  let missingQuantityRowCount = 0;
  let grandTotal: string | null = null;

  for (const group of groups) {
    const draft = drafts[group.key];
    const basis = draft?.basis ?? group.defaultBasis;
    const quantity = group.quantities[basis];
    const { value: rate, invalid: rateInvalid } = parseRateInput(draft?.rateText ?? '');
    if (quantity.value === null) missingQuantityRowCount += 1;

    const priced = quantity.value !== null && rate !== null && !rateInvalid;
    const total = priced ? multiplyDecimals(quantity.value!, rate!) : null;
    if (priced && total !== null) {
      pricedRowCount += 1;
      pricedElementCount += group.elementCount;
      grandTotal = grandTotal === null ? total : addDecimalStrings(grandTotal, total);
    } else {
      unpricedRowCount += 1;
    }

    rows.push({ group, basis, quantity, rate, rateInvalid, total, priced });
  }

  return {
    rows,
    pricedRowCount,
    pricedElementCount,
    unpricedRowCount,
    missingQuantityRowCount,
    grandTotal,
  };
}
