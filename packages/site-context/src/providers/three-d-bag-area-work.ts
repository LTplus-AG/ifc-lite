/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { FEATURE_METADATA_WORK_LIMIT, jsonObject, SNAPSHOT_METADATA_WORK_LIMIT } from '../snapshot-validation-data.js';
import { bagObject } from './three-d-bag.js';

/** What an area with this many CityObjects may use. The rest covers source, query, and layer declarations. */
export function areaMetadataLimit(objects: number): number {
  return SNAPSHOT_METADATA_WORK_LIMIT * 0.9 + FEATURE_METADATA_WORK_LIMIT * objects;
}
// 50 buildings in the centre of Amsterdam take about 760,000.
export const PAGE_METADATA_WORK_LIMIT = 1_500_000;

export class AreaPageLimit extends Error {}

const SURFACE_DEPTH = new Map([
  ['MultiSurface', 1], ['CompositeSurface', 1], ['Solid', 2], ['MultiSolid', 3], ['CompositeSolid', 3],
]);

function jsonUnits(value: Record<string, unknown>): number {
  const budget = { remaining: PAGE_METADATA_WORK_LIMIT };
  try {
    jsonObject(value, '3DBAG source declaration', budget);
  } catch (error) {
    if (budget.remaining < 0) throw new AreaPageLimit('3DBAG page exceeds its snapshot metadata work cap');
    throw error;
  }
  return PAGE_METADATA_WORK_LIMIT - budget.remaining;
}

// This is an upper bound for the feature wrappers emitted by contextSnapshotFromCityModel.
// The variable-size attributes and hierarchy arrays are charged using the snapshot's own rules.
export function cityObjectWork(object: Record<string, unknown>): number {
  return 256 + jsonUnits({
    Attributes: object.attributes ?? null, Parents: object.parents ?? [], Children: object.children ?? [],
  });
}

// Charge every potential Rust surface, including ones it will refuse. Each accepted surface
// emits a row with a name, geometry index, surface index, boundary path, LoD and semantics.
export function geometryWork(geometry: Record<string, unknown>): number {
  const kind = geometry.type;
  if (typeof kind !== 'string') throw new Error('3DBAG geometry type is missing');
  const depth = SURFACE_DEPTH.get(kind);
  if (depth === undefined) return 0;
  const semantics = geometry.semantics === undefined ? null : bagObject(geometry.semantics, 'surface semantics');
  const weights = new Map<number, number>();
  const rowOverhead = 28 + 2 * depth;
  let total = 0;
  const stack = [{ boundaries: geometry.boundaries, values: semantics?.values, remaining: depth }];
  while (stack.length) {
    const { boundaries, values, remaining } = stack.pop()!;
    if (remaining > 0) {
      if (!Array.isArray(boundaries) || (semantics && (!Array.isArray(values) || values.length < boundaries.length))) {
        throw new Error('3DBAG CityJSON semantics or boundaries have inconsistent nesting');
      }
      for (let i = 0; i < boundaries.length; i += 1) stack.push({
        boundaries: boundaries[i], values: Array.isArray(values) ? values[i] : null, remaining: remaining - 1,
      });
      continue;
    }
    if (!semantics || values === null) {
      total += rowOverhead + kind.length;
      continue;
    }
    if (typeof values !== 'number' || !Number.isSafeInteger(values) || values < 0
      || !Array.isArray(semantics.surfaces) || values >= semantics.surfaces.length) {
      throw new Error('3DBAG CityJSON semantic surface index is outside its table');
    }
    let weight = weights.get(values);
    if (weight === undefined) {
      const entry: unknown = semantics.surfaces[values];
      const name = entry && typeof entry === 'object' && 'type' in entry && typeof entry.type === 'string' ? entry.type : kind;
      weight = name.length + jsonUnits({ semantic: entry });
      weights.set(values, weight);
    }
    total += rowOverhead + weight;
  }
  return total;
}
