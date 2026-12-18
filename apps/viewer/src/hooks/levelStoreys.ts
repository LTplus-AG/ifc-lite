/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { LevelStorey } from '@ifc-lite/drawing-2d';
import { resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';
import { getIfcLengthUnitScale } from '../lib/geo/effective-georef.js';
import { resolveProductPlacementMeters } from '../lib/geo/product-origin.js';

/** What the level markers read off the model. */
export type LevelSource = Pick<IfcDataStore, 'spatialHierarchy' | 'entities' | 'getEntity'> &
  Partial<Pick<IfcDataStore, 'entityIndex' | 'source' | 'lengthUnitScale' | 'sourceKind' | 'schemaVersion'>>;

interface EffectiveEntity {
  type: string;
  attributes: unknown[];
}

/** One entity as the current session holds it: deleted reads as null, edits applied. */
export function readEffectiveEntity(
  source: Pick<LevelSource, 'getEntity' | 'schemaVersion'>,
  entityId: number,
  view?: MutablePropertyView | null,
): EffectiveEntity | null {
  if (view?.isDeleted?.(entityId)) return null;
  const created = view?.readNewEntity?.(entityId) ?? view?.getNewEntity?.(entityId) ?? null;
  const base = created ?? source.getEntity(entityId);
  if (!base) return null;
  if (!view) return base;
  const retype = view.getEntityTypeMutation?.(entityId)?.newType;
  const named = view.getAttributeMutationsForEntity?.(entityId) ?? [];
  const positional = view.getPositionalMutationsForEntity?.(entityId);
  if (!retype && named.length === 0 && (!positional || positional.size === 0)) {
    return base;
  }
  const resolved = resolveEffectiveEntityRecord(
    base,
    {
      retype,
      named: named.map(({ name, value }) => [name, value] as const),
      positional: positional ?? [],
    },
    source.schemaVersion,
  );
  return { type: resolved.type, attributes: resolved.attributes };
}

function parseElevationValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  if (value && typeof value === 'object' && 'real' in value && typeof (value as { real: unknown }).real === 'number') {
    const real = (value as { real: number }).real;
    return Number.isFinite(real) ? real : null;
  }
  if (Array.isArray(value) && typeof value[1] === 'number' && Number.isFinite(value[1])) {
    return value[1];
  }
  return null;
}

function collectStoreyIds(source: LevelSource, view?: MutablePropertyView | null): number[] {
  const seen = new Set<number>();
  const ids: number[] = [];
  const add = (id: number) => {
    if (seen.has(id) || view?.isDeleted?.(id)) return;
    seen.add(id);
    ids.push(id);
  };
  if (source.entityIndex) {
    for (const entity of iterateEffectiveEntityIds(source as IfcDataStore, view, ['IFCBUILDINGSTOREY'])) {
      add(entity.expressId);
    }
  }
  const fromHierarchy = source.spatialHierarchy?.storeyElevations;
  if (fromHierarchy) {
    for (const id of fromHierarchy.keys()) {
      const retype = view?.getEntityTypeMutation?.(id)?.newType;
      if (retype && retype.toUpperCase() !== 'IFCBUILDINGSTOREY') continue;
      add(id);
    }
  }
  if (!source.entityIndex) {
    for (const created of view?.getNewEntities?.() ?? []) {
      const effectiveType = view?.getEntityTypeMutation?.(created.expressId)?.newType ?? created.type;
      if (String(effectiveType).toUpperCase() === 'IFCBUILDINGSTOREY') add(created.expressId);
    }
  }
  return ids;
}

function storeyName(
  source: LevelSource,
  storeyId: number,
  effective?: EffectiveEntity | null,
  hasNameOverride = false,
): string {
  if (!hasNameOverride) {
    const fromTable = typeof source.entities?.getName === 'function' ? source.entities.getName(storeyId) : '';
    if (fromTable) return fromTable;
  }
  const rawName = typeof effective?.attributes?.[2] === 'string' && effective.attributes[2] ? effective.attributes[2] : '';
  if (rawName) return rawName;
  const rawLongName = typeof effective?.attributes?.[7] === 'string' && effective.attributes[7] ? effective.attributes[7] : '';
  return rawLongName || `#${storeyId}`;
}

/**
 * Each storey's label elevation and drawing height. Resolves storeys,
 * placements, `Elevation` and names through the live mutation view when
 * present (covering edited `Elevation`/`Name`, overlay-created storeys on
 * parsed or cache-reopened models, and tombstones) while keeping the
 * placement-derived line height (`world Z - shift + displacement`) separate
 * from the model-relative label `Elevation`. A storey whose placement chain
 * does not resolve is left out rather than drawn at a guess.
 */
export function levelStoreys(
  source: LevelSource,
  shiftY: number,
  displacementY = 0,
  view?: MutablePropertyView | null,
): LevelStorey[] {
  const out: LevelStorey[] = [];
  if (typeof source.getEntity !== 'function') return out;
  const fromHierarchy = source.spatialHierarchy?.storeyElevations;
  const unitScale = getIfcLengthUnitScale(source as IfcDataStore);
  const effectiveSource = view
    ? { ...source, getEntity: (id: number) => readEffectiveEntity(source, id, view) }
    : source;

  for (const storeyId of collectStoreyIds(source, view)) {
    const placement = resolveProductPlacementMeters(effectiveSource as IfcDataStore, storeyId);
    if (!placement || !Number.isFinite(placement.origin.z)) continue;
    const entity = readEffectiveEntity(source, storeyId, view);
    const created = Boolean(view?.readNewEntity?.(storeyId) ?? view?.getNewEntity?.(storeyId));
    const retyped = Boolean(view?.getEntityTypeMutation?.(storeyId));
    const positional = view?.getPositionalMutationsForEntity?.(storeyId);
    const named = view?.getAttributeMutationsForEntity?.(storeyId) ?? [];
    const hasElevationOverride = created || retyped || Boolean(positional?.has(9))
      || named.some((m) => m.name === 'Elevation');
    const hasNameOverride = created || retyped || Boolean(positional?.has(2) || positional?.has(7))
      || named.some((m) => m.name === 'Name' || m.name === 'LongName');

    // A null Elevation reads the live placement Z: the hierarchy holds only its
    // parse-time copy, which a placement edit leaves behind.
    const rawElevation = parseElevationValue(entity?.attributes?.[9]);
    let elevation: number;
    if (rawElevation === null) {
      elevation = placement.localZ;
    } else if (!hasElevationOverride && fromHierarchy?.has(storeyId)) {
      elevation = fromHierarchy.get(storeyId)!;
    } else {
      elevation = rawElevation * unitScale;
    }
    if (!Number.isFinite(elevation)) continue;
    out.push({
      name: storeyName(source, storeyId, entity, hasNameOverride),
      elevation,
      y: placement.origin.z - shiftY + displacementY,
    });
  }
  return out;
}
