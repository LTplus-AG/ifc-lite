/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which entities a specification has to check, from its applicability facets.
 *
 * An entity facet narrows alone: its list is short and costs nothing to build,
 * while the lists of the other facets look at the whole file. Those lists are
 * in `getAllEntityIds()` order, and so is their intersection.
 */

import type { IDSFacet, IFCDataAccessor } from '../types.js';
import { containsRefusedPattern } from '../constraints/match-family.js';
import { filterByFacet } from '../facets/index.js';

/**
 * Select the narrowest candidate superset across `applicabilityFacets`,
 * falling back to `accessor.getAllEntityIds()` when no facet can narrow.
 *
 * Two kinds of facet can end the check of an entity with an error: one with a
 * refused pattern, and a property facet that has no index, because a caller's
 * own lookup may throw. Dropping entities by another facet could hide that
 * error, so such a specification is narrowed by entity type alone.
 */
export function selectBroadphaseCandidates(
  applicabilityFacets: readonly IDSFacet[],
  accessor: IFCDataAccessor
): number[] {
  for (const facet of applicabilityFacets) {
    const ofType = facet.type === 'entity' ? filterByFacet(facet, accessor) : undefined;
    if (ofType !== undefined) return ofType;
  }
  if (applicabilityFacets.some(containsRefusedPattern)) return accessor.getAllEntityIds();

  const lists: number[][] = [];
  for (const facet of applicabilityFacets) {
    const list = filterByFacet(facet, accessor);
    if (list) lists.push(list);
    else if (facet.type === 'property') return accessor.getAllEntityIds();
  }
  if (lists.length === 0) return accessor.getAllEntityIds();
  const [shortest, ...others] = lists.sort((a, b) => a.length - b.length);
  const sets = others.map((list) => new Set(list));
  return shortest.filter((id) => sets.every((set) => set.has(id)));
}
