/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityTable, RelationshipGraph, SpatialNode } from '@ifc-lite/data';
import { RelationshipType, isSpaceLikeSpatialType, isStoreyLikeSpatialType } from '@ifc-lite/data';

/** A storey with the spatial children it aggregates, recorded during the hierarchy walk. */
export interface SpaceClaim { storeyId: number; childNodes: SpatialNode[] }

/**
 * The claims of storeys on spaces that are part of something above the storeys,
 * such as the building, and only contained in a storey (#14643). `parent` is
 * the node the tree shows the spaces under; the first storey that contains a
 * space and that the project holds claims it.
 */
export function claimsByContainment(
  parent: Pick<SpatialNode, 'type' | 'children'>, entities: EntityTable, relationships: RelationshipGraph, reachable: ReadonlySet<number>,
): SpaceClaim[] {
  if (isStoreyLikeSpatialType(parent.type) || isSpaceLikeSpatialType(parent.type)) return [];
  return parent.children.filter((child) => isSpaceLikeSpatialType(child.type)).flatMap((child) => {
    const storey = relationships.inverse.getEdges(child.expressId, RelationshipType.ContainsElements)
      .find((edge) => reachable.has(edge.target) && isStoreyLikeSpatialType(entities.getTypeEnum(edge.target)));
    return storey ? [{ storeyId: storey.target, childNodes: [child] }] : [];
  });
}

/**
 * A space nested in a space a storey aggregates is on that storey (#14643),
 * and so is an element contained in any of them, with its aggregated
 * parts. The edited path
 * (`effectiveStoreyResolver`) already walks through the space; the parsed
 * model must answer the same. It runs once every storey has been visited so
 * direct containment, and the parts of a directly contained element, always
 * win whatever order the storeys were visited in. An element reached through
 * spaces on several storeys (a malformed file) goes to the lowest storey
 * express id, the same rule as `claim_through_spaces` in the Rust data model.
 * A space has one parent in the tree (`computeCanonicalParent`), so it is only
 * ever reached from the storey it is shown under.
 */
export function claimThroughSpaces(
  spaceClaims: SpaceClaim[], relationships: RelationshipGraph, elementToStorey: Map<number, number>,
): void {
  spaceClaims.sort((a, b) => a.storeyId - b.storeyId);
  for (const { storeyId, childNodes } of spaceClaims) {
    const walk = (nodes: SpatialNode[]): void => {
      for (const node of nodes) {
        if (!isSpaceLikeSpatialType(node.type)) continue;
        if (!elementToStorey.has(node.expressId)) elementToStorey.set(node.expressId, storeyId);
        for (const elementId of node.elements) {
          if (!elementToStorey.has(elementId)) elementToStorey.set(elementId, storeyId);
          const stack: number[] = [elementId];
          const seen = new Set<number>(stack);
          while (stack.length > 0) {
            for (const kid of relationships.getRelated(stack.pop() as number, RelationshipType.Aggregates, 'forward')) {
              if (seen.has(kid)) continue;
              seen.add(kid);
              if (!elementToStorey.has(kid)) elementToStorey.set(kid, storeyId);
              stack.push(kid);
            }
          }
        }
        walk(node.children);
      }
    };
    walk(childNodes);
  }
}
