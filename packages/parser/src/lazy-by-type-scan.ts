/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tree-shakeable non-materializing scan and strided sampling helpers for
 * {@link LazyByTypeMap} (and plain `Map<string, number[]>` fallbacks).
 *
 * Kept out of `LazyByTypeMap.prototype` so `parser.worker.ts` does not pay
 * startup chunk bytes for overlay/georef main-thread scanning helpers.
 */

import { LazyByTypeMap } from './lazy-by-type-map.js';

/**
 * Visit every entity ID under `key` without allocating or caching a `number[]`
 * bucket when `byType` is a {@link LazyByTypeMap} whose `key` is still cold.
 */
export function forEachTypeId(
  byType: Map<string, number[]>,
  key: string,
  fn: (id: number) => void,
): void {
  if (!byType.has(key)) return;
  if (byType instanceof LazyByTypeMap) {
    const group = byType.getColdTypeIndices(key);
    if (group !== undefined) {
      const { expressIds, typeIndices } = byType.sourceColumns;
      const n = expressIds.length;
      if (group.length === 1) {
        const target = group[0];
        for (let i = 0; i < n; i++) if (typeIndices[i] === target) fn(expressIds[i]);
      } else {
        const targets = new Set(group);
        for (let i = 0; i < n; i++) if (targets.has(typeIndices[i])) fn(expressIds[i]);
      }
      return;
    }
  }
  const materialized = byType.get(key);
  if (materialized) {
    for (let i = 0; i < materialized.length; i++) fn(materialized[i]);
  }
}

/**
 * Evenly strided sample of up to `max` entity IDs under `key` (excluding any
 * key present in `exclude`), computed directly over `sourceColumns` without
 * materializing multi-million-entry buckets such as `IFCCARTESIANPOINT`.
 */
export function sampleTypeIds(
  byType: Map<string, number[]>,
  key: string,
  max: number,
  exclude?: ReadonlyMap<number, unknown>,
): number[] {
  if (!(max > 0)) return [];
  const limit = max === Infinity ? Infinity : Math.floor(max);
  if (limit <= 0 || !byType.has(key)) return [];
  if (byType instanceof LazyByTypeMap) {
    const group = byType.getColdTypeIndices(key);
    if (group !== undefined) {
      const { expressIds, typeIndices } = byType.sourceColumns;
      const n = expressIds.length;
      const single = group.length === 1 ? group[0] : -1;
      const targets = single >= 0 ? null : new Set(group);
      const hasExclude = exclude !== undefined && exclude.size > 0;
      let total = 0;
      for (let i = 0; i < n; i++) {
        if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
        if (hasExclude && exclude!.has(expressIds[i])) continue;
        total++;
      }
      if (total === 0) return [];
      const take = Math.min(total, limit);
      const out = new Array<number>(take);
      if (total <= limit) {
        let at = 0;
        for (let i = 0; i < n; i++) {
          if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
          const id = expressIds[i];
          if (hasExclude && exclude!.has(id)) continue;
          out[at++] = id;
        }
        return out;
      }
      const step = total / limit;
      let picked = 0;
      let nextTarget = 0;
      let matchIdx = 0;
      for (let i = 0; i < n && picked < take; i++) {
        if (single >= 0 ? typeIndices[i] !== single : !targets!.has(typeIndices[i])) continue;
        const id = expressIds[i];
        if (hasExclude && exclude!.has(id)) continue;
        if (matchIdx === nextTarget) {
          out[picked++] = id;
          nextTarget = Math.floor(picked * step);
        }
        matchIdx++;
      }
      return out;
    }
  }
  const materialized = byType.get(key);
  if (!materialized || materialized.length === 0) return [];
  const filtered = exclude && exclude.size > 0 ? materialized.filter((id) => !exclude.has(id)) : materialized;
  if (filtered.length <= limit) return [...filtered];
  const step = filtered.length / limit;
  const out = new Array<number>(limit);
  for (let i = 0; i < limit; i++) out[i] = filtered[Math.floor(i * step)];
  return out;
}
