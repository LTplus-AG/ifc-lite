/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure aggregation helpers for `ifc-lite stats` — extracted so the KPI /
 * WWR / GFA math can be unit tested against a fake `bim` surface instead of
 * only through a real parsed IFC file. `statsCommand` in stats.ts wires
 * these to the SDK's `BimContext`.
 */

import { getInheritanceChainAcrossSchemas, quantitySiScale, type ProjectUnits } from '@ifc-lite/parser';
import { findPropertyInSets } from '@ifc-lite/query';
const isBlank = (value: string | undefined | null): boolean => value == null || value.trim() === '';
const firstNonBlank = (...values: Array<string | undefined | null>): string | undefined =>
  values.find((value): value is string => !isBlank(value));

export interface QuantitySet {
  name: string;
  quantities: Array<{
    name: string;
    value: unknown;
    type?: number;
    explicitUnitSiScale?: number;
    explicitUnitUnresolved?: true;
  }>;
}

export interface PropertySet {
  name: string;
  properties?: Array<{ name: string; value: unknown }>;
}

/** Minimal surface these helpers need from a `BimContext`. */
export interface QuantityBim<R = unknown> {
  quantities: (ref: R) => QuantitySet[];
}

export interface PropertyBim<R = unknown> {
  properties: (ref: R) => PropertySet[];
}

export type UnresolvedQuantityRecorder<R = unknown> = (ref: R, qsetIndex: number, quantityIndex: number) => void;

/**
 * Sum a named quantity across every quantity set on every element ref,
 * adding up all matches ("Gross" and "Net" names given as alternatives —
 * Gross/Net are two names for a slot the model only ever fills one of, not
 * two quantities to add). A quantity set holding two quantities with the
 * same name is not valid IFC — IfcElementQuantity's UniqueQuantityNames
 * WHERE rule forbids it — so this function does not try to guess intent
 * for non-compliant data; it just sums whatever is present. Returns 0 for
 * an empty list — the caller decides what an empty aggregate means (e.g. a
 * GFA fallback).
 */
export function sumQuantity<R>(
  bim: QuantityBim<R>, refs: R[], quantityNames: string[], onUnresolved?: UnresolvedQuantityRecorder<R>,
): number {
  let total = 0;
  for (const ref of refs) {
    const qsets = bim.quantities(ref);
    for (let qi = 0; qi < qsets.length; qi++) {
      const quantities = qsets[qi]!.quantities;
      for (let mi = 0; mi < quantities.length; mi++) {
        const q = quantities[mi]!;
        if (!quantityNames.includes(q.name)) continue;
        if (q.explicitUnitUnresolved) { onUnresolved?.(ref, qi, mi); continue; }
        total += Number(q.value) || 0;
      }
    }
  }
  return total;
}

/**
 * The same `bim`, with every quantity in SI (area m², volume m³, length m). A value
 * is written in the quantity's own `Unit` when it declares one, else in its
 * owning project's area/volume unit (or its length unit squared/cubed when none is
 * declared), so a sum over raw values would mix units and mislabel them. The
 * scale is the parser's `quantitySiScale`, the one the diff fingerprints use.
 * Each quantity is scaled by its own kind (a count has no factor). A quantity
 * whose own `Unit` could not be resolved has no known scale: its value is set to
 * `NaN` and flagged `explicitUnitUnresolved: true`, so aggregation sites omit it
 * from totals and count each distinct omitted member they actually read.
 */
export function withSiQuantities<B extends { quantities: (ref: never) => QuantitySet[] }>(
  bim: B, units: ProjectUnits | ((ref: unknown) => ProjectUnits),
): B {
  const resolveUnits = typeof units === 'function' ? units : () => units;
  return new Proxy(bim, {
    get(target, prop, receiver) {
      if (prop !== 'quantities') {
        const member = Reflect.get(target, prop, receiver);
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return (ref: unknown): QuantitySet[] => {
        const projectUnits = resolveUnits(ref);
        return target.quantities(ref as never).map((qset) => ({
          ...qset,
          quantities: qset.quantities.map((q) => {
            const scale = quantitySiScale(
              { name: q.name, type: q.type ?? -1, value: Number(q.value), explicitUnitSiScale: q.explicitUnitSiScale, explicitUnitUnresolved: q.explicitUnitUnresolved },
              projectUnits,
            );
            return Number.isFinite(scale)
              ? { ...q, value: Number(q.value) * scale }
              : { ...q, value: Number.NaN, explicitUnitUnresolved: true as const };
          }),
        }));
      };
    },
  });
}

function refKey(ref: unknown): string {
  if (typeof ref === 'object' && ref !== null && 'expressId' in ref) {
    const r = ref as { modelId?: unknown; expressId: unknown };
    return `${String(r.modelId ?? '')}\u0000${String(r.expressId)}`;
  }
  return JSON.stringify(ref);
}

/** The count of distinct omitted quantity members (entity + quantity set + member index) left out for want of a readable own `Unit`. */
export function createUnresolvedUnitCounter(): { record: UnresolvedQuantityRecorder; count: () => number } {
  const seen = new Set<string>();
  return {
    record: (ref, qi, mi) => { seen.add(`${refKey(ref)}\u0000${qi}\u0000${mi}`); },
    count: () => seen.size,
  };
}

/** Read a single property's value out of a named property set, or undefined. */
export function getPropertyValue<R>(bim: PropertyBim<R>, ref: R, psetName: string, propName: string): unknown {
  try {
    const psets = bim.properties(ref).filter(
      (pset): pset is PropertySet & { properties: Array<{ name: string; value: unknown }> } =>
        pset.properties !== undefined,
    );
    const prop = findPropertyInSets(psets, psetName, propName);
    if (prop) return prop.value;
  } catch {
    // Property not available
  }
  return undefined;
}

/** IFC boolean-logical literals that mean "true" across the encodings the parser hands back. */
export function isTruthyIfcBoolean(value: unknown): boolean {
  return value === true || value === 'TRUE' || value === '.T.';
}

export interface WallAggregate {
  totalWallArea: number;
  exteriorWallArea: number;
  totalWallVolume: number;
}

/**
 * Per-wall area/volume aggregation, plus the exterior-wall-area subtotal
 * used as the Window-Wall-Ratio denominator. `exteriorWallArea` is a SUBSET
 * of `totalWallArea` (every exterior wall's area is counted in both), not a
 * separate quantity — callers must not sum them.
 */
export function aggregateWalls<R>(
  bim: QuantityBim<R> & PropertyBim<R>,
  walls: Array<{ ref: R }>,
  onUnresolved?: UnresolvedQuantityRecorder<R>,
): WallAggregate {
  let totalWallArea = 0;
  let exteriorWallArea = 0;
  let totalWallVolume = 0;
  for (const w of walls) {
    let wallArea = 0;
    let wallVolume = 0;
    const qsets = bim.quantities(w.ref);
    for (let qsetIndex = 0; qsetIndex < qsets.length; qsetIndex++) {
      const qset = qsets[qsetIndex]!;
      for (let quantityIndex = 0; quantityIndex < qset.quantities.length; quantityIndex++) {
        const q = qset.quantities[quantityIndex]!;
        if (q.name === 'GrossSideArea' || q.name === 'NetSideArea') {
          if (q.explicitUnitUnresolved) {
            onUnresolved?.(w.ref, qsetIndex, quantityIndex);
          } else {
            wallArea = Number(q.value) || 0;
          }
        }
        if (q.name === 'GrossVolume' || q.name === 'NetVolume') {
          if (q.explicitUnitUnresolved) {
            onUnresolved?.(w.ref, qsetIndex, quantityIndex);
          } else {
            wallVolume = Number(q.value) || 0;
          }
        }
      }
    }
    totalWallArea += wallArea;
    totalWallVolume += wallVolume;

    const isExternal = getPropertyValue(bim, w.ref, 'Pset_WallCommon', 'IsExternal');
    if (isTruthyIfcBoolean(isExternal)) {
      exteriorWallArea += wallArea;
    }
  }
  return { totalWallArea, exteriorWallArea, totalWallVolume };
}

/**
 * Window-Wall Ratio as a percentage. Uses exterior wall area when any exists
 * (the architecturally meaningful denominator); falls back to total wall
 * area only when there is no exterior-wall data at all — NOT when exterior
 * area happens to be smaller, and not summed with total wall area.
 */
export function computeWindowWallRatio(totalWindowArea: number, exteriorWallArea: number, totalWallArea: number): number {
  const wwrBase = exteriorWallArea > 0 ? exteriorWallArea : totalWallArea;
  return wwrBase > 0 ? (totalWindowArea / wwrBase) * 100 : 0;
}

/**
 * Gross Floor Area: sum of each storey's own `GrossFloorArea` quantity
 * (a storey with none contributes 0, i.e. an empty group — it must not be
 * skipped or it would silently undercount). Falls back to the model's total
 * slab floor area only when the storey-quantity sum is exactly 0 (no storey
 * anywhere reports GFA), not per-storey.
 */
export function computeGrossFloorArea<R>(
  bim: QuantityBim<R>,
  storeys: Array<{ ref: R }>,
  fallbackTotalFloorArea: number,
  onUnresolved?: UnresolvedQuantityRecorder<R>,
): number {
  const grossFloorArea = sumQuantity(bim, storeys.map(s => s.ref), ['GrossFloorArea'], onUnresolved);
  return grossFloorArea === 0 ? fallbackTotalFloorArea : grossFloorArea;
}

/**
 * Distinct, display-ready storey names: blank/whitespace-only Names
 * (`IFCBUILDINGSTOREY('...','',...)`) are dropped, same as a genuinely
 * absent one, rather than surfacing as a blank entry in the storey list.
 */
export function computeStoreyNames(storeys: Array<{ name?: string | null }>): string[] {
  return storeys.map(s => s.name).filter((name): name is string => !isBlank(name));
}

/**
 * The first `IfcBuilding`'s display name, or `'(unnamed)'` when absent OR
 * blank/whitespace-only — `?? '(unnamed)'` alone only falls through on
 * null/undefined, so a present-but-blank `Name` was returned verbatim.
 */
export function computeBuildingName(buildings: Array<{ name?: string | null }>): string {
  return firstNonBlank(buildings[0]?.name) ?? '(unnamed)';
}

export interface MaterialSummaryEntry {
  name: string;
  count: number;
  volume: number;
}

export interface MaterialsBim<R = unknown> extends QuantityBim<R> {
  materials: (ref: R) => { materials?: Array<string | { name?: string }>; name?: string } | null | undefined;
}

/**
 * Per-material element count and summed Gross/NetVolume, sorted by element
 * count descending (most common material first).
 */
export function computeMaterialSummary<R>(
  bim: MaterialsBim<R>,
  elements: Array<{ ref: R }>,
  round: (n: number) => number,
  onUnresolved?: UnresolvedQuantityRecorder<R>,
): MaterialSummaryEntry[] {
  const materialVolumes = new Map<string, number>();
  const materialCounts = new Map<string, number>();
  for (const e of elements) {
    const mat = bim.materials(e.ref);
    const first = mat?.materials?.[0];
    const firstName = typeof first === 'string' ? first : first?.name;
    // A whitespace-only name (`IFCMATERIAL('   ',$,$)`) is falsy-but-truthy
    // — a bare `!matName` guard on `firstName ?? mat?.name` let it through
    // as a whitespace-string map key instead of skipping it like a
    // genuinely blank/absent one.
    const matName = firstNonBlank(firstName, mat?.name);
    if (!matName) continue;

    materialCounts.set(matName, (materialCounts.get(matName) ?? 0) + 1);

    // One volume per element, same single-slot rule as `aggregateWalls`'s
    // wallVolume: Gross/Net are alternative names for the same slot, and a
    // second IfcElementQuantity set on the same element (e.g. a
    // vendor-specific set alongside the standard Qto_ set) restates the same
    // physical volume rather than adding to it.
    const qsets = bim.quantities(e.ref);
    qsetLoop: for (let qsetIndex = 0; qsetIndex < qsets.length; qsetIndex++) {
      const qset = qsets[qsetIndex]!;
      for (let quantityIndex = 0; quantityIndex < qset.quantities.length; quantityIndex++) {
        const q = qset.quantities[quantityIndex]!;
        if (q.name === 'GrossVolume' || q.name === 'NetVolume') {
          if (q.explicitUnitUnresolved) {
            onUnresolved?.(e.ref, qsetIndex, quantityIndex);
            continue;
          }
          materialVolumes.set(matName, (materialVolumes.get(matName) ?? 0) + (Number(q.value) || 0));
          break qsetLoop;
        }
      }
    }
  }

  return [...materialCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({
      name,
      count,
      volume: round(materialVolumes.get(name) ?? 0),
    }));
}

/**
 * Supertypes that mark an entity as not a physical building element. Matched
 * against the whole inheritance chain, so every leaf is covered without a hand
 * list: `IfcSpatialElement`/`IfcSpatialStructureElement` subsume the containers
 * and every IFC4X3 facility-part leaf (`IfcExternalSpatialElement`,
 * `IfcMarinePart`, ...), `IfcGroup` subsumes `IfcZone`/`IfcSystem`/
 * `IfcBuiltSystem`/..., `IfcContext` covers `IfcProject`, and `IfcAnnotation`
 * matches itself. Both spatial supertypes are named because IFC2X3 has no
 * `IfcSpatialElement` — `IfcSpatialStructureElement` descends straight from
 * `IfcProduct` there.
 */
const NON_ELEMENT_SUPERTYPES = new Set([
  'IfcSpatialElement', 'IfcSpatialStructureElement',
  'IfcGroup', 'IfcContext', 'IfcAnnotation',
]);

const nonElementByType = new Map<string, boolean>();

/**
 * Scope an unfiltered `bim.query().toArray()` result down to physical building
 * elements, for the material summary and validation stats. `bim.query()` with
 * no type filter answers with every `IfcObjectDefinition` occurrence, so
 * spatial containers, groupings and drafting annotations would otherwise inflate
 * the material summary and the `unnamedElements`/`duplicateGlobalIds` counts (an
 * `IfcAnnotation` dimension line never carries a Name and is not a defect).
 *
 * Excluding rather than testing for `IfcElement` is deliberate: a positive test
 * would also drop `IfcGrid`, `IfcPort` and the structural-analysis items, which
 * this fix has no opinion about — they stay counted exactly as before.
 */
export function filterBuildingElements<T extends { type: string }>(entities: T[]): T[] {
  return entities.filter(e => {
    let nonElement = nonElementByType.get(e.type);
    if (nonElement === undefined) {
      nonElement = getInheritanceChainAcrossSchemas(e.type).some(a => NON_ELEMENT_SUPERTYPES.has(a));
      nonElementByType.set(e.type, nonElement);
    }
    return !nonElement;
  });
}

export interface ValidationSummary {
  duplicateGlobalIds: number;
  unnamedElements: number;
}

/**
 * Model-health checks: how many GlobalIds are duplicated (a count of
 * *offending IDs*, not of duplicate rows — three elements sharing one
 * GlobalId count as 1 here, matching the original implementation) and how
 * many elements have no name / an empty-string name.
 */
export function computeValidation(elements: Array<{ globalId?: unknown; name?: unknown }>): ValidationSummary {
  const globalIds = elements.map(e => e.globalId).filter(Boolean) as string[];
  const globalIdCounts = new Map<string, number>();
  for (const id of globalIds) {
    globalIdCounts.set(id, (globalIdCounts.get(id) ?? 0) + 1);
  }
  const duplicateGlobalIds = [...globalIdCounts.entries()].filter(([, count]) => count > 1).length;
  const unnamedElements = elements.filter(e => !e.name || e.name === '').length;
  return { duplicateGlobalIds, unnamedElements };
}
