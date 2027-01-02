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

import { edgeSurvives, RelationshipType } from '@ifc-lite/data';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { createElementFieldReader } from '@/lib/charts/element-field-reader';
import { effectiveScheduleGroups } from '@/lib/effective-spatial-groups';
import { isPhysicalObjectClass } from '@/lib/ifc-class-roles';
import { entityUnitContexts } from '@/lib/units/entity-project-units';
import { readEffectiveMutationRelationships } from '@/store/slices/mutationRuntimeBridge.entry';
import { addDecimalStrings } from './decimal-sum';
import {
  makeElementQuantityReader,
  pickElementQuantities,
  toSiQuantityValue,
  type QuantitySetLike,
} from './cost-element-quantities';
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
  /** Number of elements in this group that decompose into live physical child parts via `IfcRelAggregates`. */
  decomposedParentCount: number;
  quantities: Record<CostQuantityBasis, CostQuantitySummary>;
  /** Preferred basis only when every element in the group carries it; otherwise `'count'`. */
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
  /** Total elements in priced groups (measured + missing). */
  pricedElementCount: number;
  /** Elements in priced groups that actually contributed a quantity to their priced basis. */
  pricedMeasuredElementCount: number;
  /** Elements in priced groups missing the priced basis (`pricedElementCount - pricedMeasuredElementCount`). */
  pricedMissingElementCount: number;
  /** Missing-element counts grouped by physical basis for honest summary reporting. */
  missingByBasis: Partial<Record<Exclude<CostQuantityBasis, 'count'>, number>>;
  unpricedRowCount: number;
  missingQuantityRowCount: number;
  /** Exact decimal grand total across priced rows, or `null` when no row is priced. */
  grandTotal: string | null;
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

/** Find live physical elements that decompose into at least one live physical part via `IfcRelAggregates`. */
function findDecomposedPhysicalParents(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  livePhysicalIds: ReadonlySet<number>,
): Set<number> {
  const parents = new Set<number>();
  if (!store.relationships) return parents;
  const activeView = view?.hasPendingChanges() ? view : undefined;
  const overlay = activeView ? readEffectiveMutationRelationships(store, activeView) : null;
  const superseded = (id: number) => Boolean(activeView?.isDeleted(id) || overlay?.supersededSourceIds.has(id));

  for (const parentId of livePhysicalIds) {
    for (const edge of store.relationships.forward.getEdges(parentId, RelationshipType.Aggregates)) {
      if (!edgeSurvives(edge, superseded)) continue;
      if (livePhysicalIds.has(edge.target)) {
        parents.add(parentId);
        break;
      }
    }
  }
  if (overlay) {
    for (const rel of overlay.relationships) {
      if (rel.relationshipType.toUpperCase() !== 'IFCRELAGGREGATES') continue;
      for (const p of rel.relating) {
        if (!livePhysicalIds.has(p)) continue;
        if (rel.related.some(child => livePhysicalIds.has(child))) parents.add(p);
      }
    }
  }
  return parents;
}

function buildGroup(
  key: string,
  ifcClass: string,
  elementIds: number[],
  readQsets: (id: number) => ReadonlyArray<QuantitySetLike>,
  unitContexts: ReturnType<typeof entityUnitContexts>,
  decomposedParents: ReadonlySet<number>,
  storey?: { id: number; name: string; elevation: number },
): CostElementGroup {
  let areaSum = 0; let areaCount = 0;
  let volumeSum = 0; let volumeCount = 0;
  let lengthSum = 0; let lengthCount = 0;
  let decomposedParentCount = 0;

  for (const id of elementIds) {
    if (decomposedParents.has(id)) decomposedParentCount += 1;
    const qsets = readQsets(id);
    if (qsets.length === 0) continue;
    const units = unitContexts.of(id);
    const projectUnits = units.status === 'unavailable' ? null : units.value;
    const picked = pickElementQuantities(qsets);

    const areaSi = toSiQuantityValue(picked.area, projectUnits);
    if (areaSi !== undefined) {
      areaSum += areaSi;
      areaCount += 1;
    }
    const volumeSi = toSiQuantityValue(picked.volume, projectUnits);
    if (volumeSi !== undefined) {
      volumeSum += volumeSi;
      volumeCount += 1;
    }
    const lengthSi = toSiQuantityValue(picked.length, projectUnits);
    if (lengthSi !== undefined) {
      lengthSum += lengthSi;
      lengthCount += 1;
    }
  }

  const total = elementIds.length;
  const quantities: Record<CostQuantityBasis, CostQuantitySummary> = {
    count: { value: total, measuredCount: total, missingCount: 0 },
    area: { value: areaCount > 0 ? cleanQuantityPrecision(areaSum) : null, measuredCount: areaCount, missingCount: total - areaCount },
    volume: { value: volumeCount > 0 ? cleanQuantityPrecision(volumeSum) : null, measuredCount: volumeCount, missingCount: total - volumeCount },
    length: { value: lengthCount > 0 ? cleanQuantityPrecision(lengthSum) : null, measuredCount: lengthCount, missingCount: total - lengthCount },
  };

  const preferred = preferredBasisForClass(ifcClass);
  const defaultBasis =
    quantities[preferred].value !== null && quantities[preferred].missingCount === 0
      ? preferred
      : 'count';

  return {
    key,
    ifcClass,
    ...(storey ? { storeyId: storey.id, storeyName: storey.name, storeyElevation: storey.elevation } : {}),
    elementIds,
    elementCount: total,
    decomposedParentCount,
    quantities,
    defaultBasis,
  };
}

/** Preserve full calculation precision while stripping binary float dust (never zeroes tiny positive values like 0.00004 m³). */
function cleanQuantityPrecision(value: number): number {
  return value === 0 ? 0 : Number(value.toPrecision(12));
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

  const seenIds = new Set<number>();
  for (const { expressId, type } of iterateEffectiveEntityIds(store, view)) {
    if (seenIds.has(expressId) || !isPhysicalObjectClass(type)) continue;
    seenIds.add(expressId);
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

  const decomposedParents = findDecomposedPhysicalParents(store, view, seenIds);
  const readQsets = makeElementQuantityReader(store, view);
  const unitContexts = entityUnitContexts(store, view);
  const groups: CostElementGroup[] = [];
  for (const [key, bucket] of buckets) {
    bucket.elementIds.sort((a, b) => a - b);
    groups.push(buildGroup(key, bucket.ifcClass, bucket.elementIds, readQsets, unitContexts, decomposedParents, bucket.storey));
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

const MAX_RATE_VALUE = 1e15;

/** Parse a user-typed non-negative finite rate. Blank string returns `null`. */
export function parseRateInput(raw: string): { value: number | null; invalid: boolean } {
  const trimmed = raw.trim().replace(',', '.');
  if (trimmed === '') return { value: null, invalid: false };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_RATE_VALUE) return { value: null, invalid: true };
  return { value: parsed, invalid: false };
}

/** Expand a non-negative finite JS number (including scientific notation) into exact integer digits + decimal scale. */
function numberToExactDecimal(n: number): { value: bigint; scale: number } {
  if (n === 0) return { value: 0n, scale: 0 };
  const raw = n.toString().toLowerCase();
  const [mantissa, expPart] = raw.split('e');
  const exp = expPart ? Number.parseInt(expPart, 10) : 0;
  const dot = mantissa.indexOf('.');
  const fracLen = dot === -1 ? 0 : mantissa.length - dot - 1;
  const digits = (dot === -1 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1)).replace(/^0+/, '') || '0';
  const netShift = exp - fracLen;
  if (netShift >= 0) {
    return { value: BigInt(digits + '0'.repeat(netShift)), scale: 0 };
  }
  return { value: BigInt(digits), scale: -netShift };
}

/** Exact decimal multiplication of two finite non-negative JS numbers as string (supports scientific notation and arbitrary precision). */
function multiplyDecimals(a: number, b: number): string {
  const left = numberToExactDecimal(a);
  const right = numberToExactDecimal(b);
  const product = left.value * right.value;
  if (product === 0n) return '0';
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
  let pricedMeasuredElementCount = 0;
  let pricedMissingElementCount = 0;
  const missingByBasis: Partial<Record<Exclude<CostQuantityBasis, 'count'>, number>> = {};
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
      pricedMeasuredElementCount += quantity.measuredCount;
      pricedMissingElementCount += quantity.missingCount;
      if (quantity.missingCount > 0 && basis !== 'count') {
        missingByBasis[basis] = (missingByBasis[basis] ?? 0) + quantity.missingCount;
      }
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
    pricedMeasuredElementCount,
    pricedMissingElementCount,
    missingByBasis,
    unpricedRowCount,
    missingQuantityRowCount,
    grandTotal,
  };
}
