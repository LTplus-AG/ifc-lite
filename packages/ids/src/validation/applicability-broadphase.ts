/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Broadphase candidate selection across all applicability facets.
 *
 * Ordering contract:
 *  - When an entity facet provides candidates (`filterByEntityFacet`), its
 *    exact order is preserved (e.g. enumeration order, retyped entities).
 *  - Otherwise, every non-entity broadphase method returns candidates in
 *    `getAllEntityIds()` order, so intersecting from the smallest bucket
 *    preserves `getAllEntityIds()` order at minimal cost.
 */

import type { IDSFacet, IFCDataAccessor } from '../types.js';
import { containsRefusedPattern } from '../constraints/match-family.js';
import { filterByFacet } from '../facets/index.js';

export type CandidateSetCache = WeakMap<number[], Set<number>>;

function toIdSet(list: number[], cache: CandidateSetCache): Set<number> {
  let set = cache.get(list);
  if (!set) {
    set = new Set(list);
    cache.set(list, set);
  }
  return set;
}

function intersectPreservingOrder(
  base: number[],
  others: number[][],
  cache: CandidateSetCache
): number[] {
  const sets = others.map((list) => toIdSet(list, cache));
  const out: number[] = [];
  for (let i = 0; i < base.length; i++) {
    const id = base[i];
    let keep = true;
    for (let j = 0; j < sets.length; j++) {
      if (!sets[j].has(id)) {
        keep = false;
        break;
      }
    }
    if (keep) out.push(id);
  }
  return out;
}

/**
 * Select the narrowest candidate superset across `applicabilityFacets`,
 * falling back to `accessor.getAllEntityIds()` when no facet can narrow.
 *
 * A refused pattern fails its specification only when an entity is checked
 * against it. Dropping entities by another facet could hide that, so such a
 * specification is narrowed by entity type alone.
 */
export function selectBroadphaseCandidates(
  applicabilityFacets: readonly IDSFacet[],
  accessor: IFCDataAccessor,
  candidateSetCache: CandidateSetCache
): number[] {
  if (applicabilityFacets.some(containsRefusedPattern)) {
    for (const facet of applicabilityFacets) {
      const filtered = facet.type === 'entity' ? filterByFacet(facet, accessor) : undefined;
      if (filtered !== undefined) return filtered;
    }
    return accessor.getAllEntityIds();
  }

  let entityCandidates: number[] | undefined;
  const extraLists: number[][] = [];

  for (const facet of applicabilityFacets) {
    const filtered = filterByFacet(facet, accessor);
    if (filtered === undefined) continue;
    if (filtered.length === 0) return [];
    if (facet.type === 'entity' && entityCandidates === undefined) {
      entityCandidates = filtered;
    } else {
      extraLists.push(filtered);
    }
  }

  if (entityCandidates !== undefined) {
    if (extraLists.length === 0) return entityCandidates;
    return intersectPreservingOrder(entityCandidates, extraLists, candidateSetCache);
  }

  if (extraLists.length === 0) {
    return accessor.getAllEntityIds();
  }
  if (extraLists.length === 1) {
    return extraLists[0];
  }

  let smallestIdx = 0;
  for (let i = 1; i < extraLists.length; i++) {
    if (extraLists[i].length < extraLists[smallestIdx].length) {
      smallestIdx = i;
    }
  }
  const base = extraLists[smallestIdx];
  const others = extraLists.filter((_, idx) => idx !== smallestIdx);
  return intersectPreservingOrder(base, others, candidateSetCache);
}
