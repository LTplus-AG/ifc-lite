/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-element quantity selection and SI conversion for cost estimation.
 *
 * Picks at most ONE canonical area, volume, and length quantity per element
 * (preventing duplicate quantity sets or multiple area definitions on a single
 * element from double-counting), and converts each picked quantity to SI using
 * `@ifc-lite/parser`'s `quantitySiScale` so explicit per-quantity units win
 * over project units and unreadable units stay missing (`undefined`) rather
 * than being silently treated as SI.
 */

import { QuantityType, RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractQuantitiesOnDemand,
  extractTypeQuantitiesOnDemand,
  quantitySiScale,
  type IfcDataStore,
  type ProjectUnits,
} from '@ifc-lite/parser';
import { effectiveQuantitySets } from '@/components/viewer/properties/effectiveSets';

export interface QuantityLike {
  name: string;
  type: number;
  value: number;
  explicitUnitSiScale?: number;
  explicitUnitUnresolved?: true;
  explicitUnit?: string;
}

export interface QuantitySetLike {
  quantities: ReadonlyArray<QuantityLike>;
}

function rankMap(names: readonly string[]): ReadonlyMap<string, number> {
  return new Map(names.map((n, i) => [n, i]));
}

const AREA_RANKS = rankMap([
  'netarea',
  'grossarea',
  'netsidearea',
  'grosssidearea',
  'netfloorarea',
  'grossfloorarea',
  'netsurfacearea',
  'grosssurfacearea',
  'outersurfacearea',
  'area',
]);
// CrossSectionArea is a profile section area, never a surface extent.
const AREA_FALLBACK_DENY = new Set(['crosssectionarea']);
const VOLUME_RANKS = rankMap(['netvolume', 'grossvolume', 'volume']);
const LENGTH_RANKS = rankMap(['netlength', 'grosslength', 'length', 'perimeter']);

/**
 * Pick at most one quantity record per dimension (area, volume, length) from an
 * element's quantity sets, preserving explicit per-quantity unit metadata.
 */
export function pickElementQuantities(qsets: ReadonlyArray<QuantitySetLike>): {
  area?: QuantityLike;
  volume?: QuantityLike;
  length?: QuantityLike;
} {
  let areaRank = Number.POSITIVE_INFINITY;
  let areaQ: QuantityLike | undefined;
  let areaFbName: string | undefined;
  let areaFbQ: QuantityLike | undefined;

  let volRank = Number.POSITIVE_INFINITY;
  let volQ: QuantityLike | undefined;
  let volFbName: string | undefined;
  let volFbQ: QuantityLike | undefined;

  let lenRank = Number.POSITIVE_INFINITY;
  let lenQ: QuantityLike | undefined;

  for (const set of qsets) {
    for (const q of set.quantities) {
      if (!Number.isFinite(q.value) || q.value < 0) continue;
      const key = q.name.toLowerCase();
      if (q.type === QuantityType.Area) {
        const rank = AREA_RANKS.get(key);
        if (rank !== undefined) {
          if (rank <= areaRank) { areaRank = rank; areaQ = q; }
        } else if (!AREA_FALLBACK_DENY.has(key) && (areaFbName === undefined || key <= areaFbName)) {
          areaFbName = key; areaFbQ = q;
        }
      } else if (q.type === QuantityType.Volume) {
        const rank = VOLUME_RANKS.get(key);
        if (rank !== undefined) {
          if (rank <= volRank) { volRank = rank; volQ = q; }
        } else if (volFbName === undefined || key <= volFbName) {
          volFbName = key; volFbQ = q;
        }
      } else if (q.type === QuantityType.Length) {
        const rank = LENGTH_RANKS.get(key);
        if (rank !== undefined && rank <= lenRank) {
          lenRank = rank; lenQ = q;
        }
      }
    }
  }

  return {
    area: areaRank !== Number.POSITIVE_INFINITY ? areaQ : areaFbQ,
    volume: volRank !== Number.POSITIVE_INFINITY ? volQ : volFbQ,
    length: lenQ,
  };
}

/**
 * Convert one picked quantity to canonical SI (`m²`, `m³`, `m`). Returns
 * `undefined` when its unit is unresolved or the project units are unavailable
 * without an explicit per-quantity SI scale.
 */
export function toSiQuantityValue(
  quantity: QuantityLike | undefined,
  projectUnits: ProjectUnits | null,
): number | undefined {
  if (!quantity || !Number.isFinite(quantity.value) || quantity.value < 0) return undefined;
  if (quantity.explicitUnitUnresolved) return undefined;
  let scale: number;
  if (quantity.explicitUnitSiScale !== undefined) {
    scale = quantity.explicitUnitSiScale;
  } else if (projectUnits) {
    scale = quantitySiScale(quantity as Parameters<typeof quantitySiScale>[0], projectUnits);
  } else {
    return undefined;
  }
  if (!Number.isFinite(scale) || scale <= 0) return undefined;
  const converted = quantity.value * scale;
  return Number.isFinite(converted) && converted >= 0 ? converted : undefined;
}

/** Read effective occurrence quantities with type-level fallback. */
export function makeElementQuantityReader(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): (entityId: number) => ReadonlyArray<QuantitySetLike> {
  const baseSets = (id: number) => extractQuantitiesOnDemand(store, id);
  const typeCache = new Map<number, ReadonlyArray<QuantitySetLike>>();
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
