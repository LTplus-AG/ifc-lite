/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit conversion, source-unit tracking, owning-project lookup, and
 * unresolved-unit counting for `computeModelStats` (#12374).
 */

import { QuantityType, RelationshipType } from '@ifc-lite/data';
import {
  extractProjectUnits,
  quantitySiScale,
  resolveOwningIfcProjectId,
  type IfcDataStore,
  type ProjectUnits,
} from '@ifc-lite/parser';
import type { EntityData, EntityRef } from '../types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function copyMissingMeasurement<T extends object>(source: object, target: T): T {
  if (Reflect.get(source, MISSING_MEASUREMENT_SYMBOL) === true) {
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return target;
}

type RelatedLookup = NonNullable<Parameters<typeof resolveOwningIfcProjectId>[1]>;

interface ScalableQuantity {
  name: string;
  value: unknown;
  type?: number;
  explicitUnit?: string;
  explicitUnitSiScale?: number;
  explicitUnitUnresolved?: true;
  sourceUnit?: string;
  convertedFromNonSi?: true;
}

export interface ScalableQuantitySet {
  name: string;
  quantities: ScalableQuantity[];
}

export type UnresolvedQuantityRecorder<R = unknown> = (ref: R, qsetIndex: number, quantityIndex: number) => void;

export interface SourceUnitTracker {
  record: (q: { sourceUnit?: string; convertedFromNonSi?: true }) => void;
  units: () => string[] | undefined;
}

/**
 * Resolve the display symbol of the unit a quantity was authored in: its own
 * explicit `Unit` first, else its owning project's area/volume/length unit.
 */
function resolveQuantitySourceUnit(
  q: { type?: number; explicitUnit?: string },
  units: ProjectUnits,
): string | undefined {
  if (q.explicitUnit) return q.explicitUnit;
  switch (q.type) {
    case QuantityType.Length:
      return units.unitForMeasure('IfcLengthMeasure')?.symbol ?? 'm';
    case QuantityType.Area:
      return units.unitForMeasure('IfcAreaMeasure')?.symbol ?? 'm²';
    case QuantityType.Volume:
      return units.unitForMeasure('IfcVolumeMeasure')?.symbol ?? 'm³';
    default:
      return undefined;
  }
}

/**
 * Tracks contributing source units for one aggregated total. Returns the
 * deduplicated list only when at least one non-SI quantity was converted,
 * leaving pure-SI models unchanged (`undefined`).
 */
export function createSourceUnitTracker(): SourceUnitTracker {
  const seen = new Set<string>();
  let converted = false;
  return {
    record: (q) => {
      if (q.sourceUnit) seen.add(q.sourceUnit);
      if (q.convertedFromNonSi) converted = true;
    },
    units: () => (converted && seen.size > 0 ? [...seen] : undefined),
  };
}

/**
 * The same `bim`, with every quantity in SI (area m², volume m³, length m). A value
 * is written in the quantity's own `Unit` when it declares one, else in its
 * owning project's area/volume unit (or its length unit squared/cubed when none is
 * declared). Each scaled quantity carries its authored `sourceUnit` and marks
 * `convertedFromNonSi: true` when `scale !== 1`. A quantity whose own `Unit` could
 * not be resolved has no known scale: its value is set to `NaN` and flagged
 * `explicitUnitUnresolved: true`, so aggregation sites omit it from totals and
 * count each distinct omitted member they actually read.
 */
export function withSiQuantities<B extends { quantities: (ref: never) => ScalableQuantitySet[] }>(
  bim: B,
  units: ProjectUnits | ((ref: unknown) => ProjectUnits),
): B {
  const resolveUnits = typeof units === 'function' ? units : () => units;
  return new Proxy(bim, {
    get(target, prop, receiver) {
      if (prop !== 'quantities') {
        const member = Reflect.get(target, prop, receiver);
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return (ref: unknown): ScalableQuantitySet[] => {
        const projectUnits = resolveUnits(ref);
        return target.quantities(ref as never).map((qset) => ({
          ...qset,
          quantities: qset.quantities.map((q) => {
            const scale = quantitySiScale(
              {
                name: q.name,
                type: q.type ?? -1,
                value: Number(q.value),
                explicitUnitSiScale: q.explicitUnitSiScale,
                explicitUnitUnresolved: q.explicitUnitUnresolved,
              },
              projectUnits,
            );
            if (!Number.isFinite(scale)) {
              return copyMissingMeasurement(q, { ...q, value: Number.NaN, explicitUnitUnresolved: true as const });
            }
            const sourceUnit = resolveQuantitySourceUnit(q, projectUnits);
            return copyMissingMeasurement(q, {
              ...q,
              value: Number(q.value) * scale,
              ...(sourceUnit ? { sourceUnit } : {}),
              ...(scale !== 1 ? { convertedFromNonSi: true as const } : {}),
            });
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

const REL_TYPE_NAME: Partial<Record<RelationshipType, string>> = {
  [RelationshipType.ContainsElements]: 'IfcRelContainedInSpatialStructure',
  [RelationshipType.Aggregates]: 'IfcRelAggregates',
  [RelationshipType.DefinesByType]: 'IfcRelDefinesByType',
};

export interface RelatedBim {
  related?: (ref: EntityRef, relType: string, direction: 'forward' | 'inverse') => EntityData[];
}

/**
 * Per-entity `ProjectUnits` resolver for `computeModelStats`. Single-project
 * files take a zero-cost fast path. Multi-project files resolve each entity's
 * owning `IfcProject` through `rawBim.related` (so pending containment and
 * aggregation edits are respected) with fallback to `store.relationships`.
 */
export function createProjectUnitsResolver(rawBim: RelatedBim, store: IfcDataStore): (ref: unknown) => ProjectUnits {
  const defaultUnits = extractProjectUnits(store.source, store.entityIndex);
  // @raw-entity-enumeration-ok source IfcProject ids determine whether per-entity owning-project unit resolution is needed
  const projectIds = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (projectIds.length <= 1) return () => defaultUnits;

  const byProject = new Map<number, ProjectUnits>();
  if (projectIds[0] !== undefined) byProject.set(projectIds[0], defaultUnits);

  const liveRelated = typeof rawBim.related === 'function' ? rawBim.related.bind(rawBim) : undefined;
  const lookups = new Map<string, RelatedLookup>();
  const relationshipsForModel = (modelId: string | undefined): RelatedLookup | undefined => {
    if (!liveRelated || modelId === undefined) return store.relationships;
    let lookup = lookups.get(modelId);
    if (!lookup) {
      lookup = {
        getRelated(entityId, relType, direction) {
          const relName = REL_TYPE_NAME[relType];
          if (!relName) return store.relationships?.getRelated(entityId, relType, direction) ?? [];
          return liveRelated({ modelId, expressId: entityId }, relName, direction).map((entity) => entity.ref.expressId);
        },
      };
      lookups.set(modelId, lookup);
    }
    return lookup;
  };

  return (ref: unknown): ProjectUnits => {
    const obj = typeof ref === 'object' && ref !== null && 'expressId' in ref
      ? (ref as { modelId?: unknown; expressId: unknown })
      : undefined;
    const expressId = obj && typeof obj.expressId === 'number' ? obj.expressId : undefined;
    if (expressId === undefined) return defaultUnits;
    const modelId = typeof obj?.modelId === 'string' ? obj.modelId : undefined;
    const ownerId = resolveOwningIfcProjectId(store.entityIndex, relationshipsForModel(modelId), expressId);
    if (ownerId === undefined) return defaultUnits;
    let units = byProject.get(ownerId);
    if (!units) {
      units = extractProjectUnits(store.source, store.entityIndex, ownerId).withFileUnits(defaultUnits);
      byProject.set(ownerId, units);
    }
    return units;
  };
}
