/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IDSBoundsConstraint, IDSConstraint, IDSFacet } from '../types.js';
import { hasUnverifiableBounds } from '../constraints/match-bounds.js';
import { conjunctiveFacetsOf } from '../constraints/match-family.js';

function brokenBounds(constraint?: IDSConstraint): IDSBoundsConstraint | undefined {
  if (!constraint) return undefined;
  if (constraint.type === 'bounds' && hasUnverifiableBounds(constraint)) return constraint;
  for (const sibling of conjunctiveFacetsOf(constraint) ?? []) {
    if (sibling.type === 'bounds' && hasUnverifiableBounds(sibling)) return sibling;
  }
  return undefined;
}

// Inspect the requirement independently of the entity. A missing field, a
// failed name lookup or an earlier conjunct can short-circuit matchBounds.
export function unverifiableBounds(facet: IDSFacet): IDSBoundsConstraint | undefined {
  switch (facet.type) {
    case 'entity':
      return brokenBounds(facet.name) ?? brokenBounds(facet.predefinedType);
    case 'attribute':
      return brokenBounds(facet.name) ?? brokenBounds(facet.value);
    case 'property':
      return brokenBounds(facet.propertySet) ?? brokenBounds(facet.baseName) ??
        brokenBounds(facet.dataType) ?? brokenBounds(facet.value);
    case 'classification':
      return brokenBounds(facet.system) ?? brokenBounds(facet.value);
    case 'material':
      return brokenBounds(facet.value);
    case 'partOf': {
      if (facet.entity) {
        const bounds = unverifiableBounds(facet.entity);
        if (bounds) return bounds;
      }
      for (const nested of facet.facets ?? []) {
        const bounds = unverifiableBounds(nested);
        if (bounds) return bounds;
      }
      return undefined;
    }
  }
}
