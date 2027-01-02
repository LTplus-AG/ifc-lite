/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityTable, RelationshipGraph, SpatialNode } from '@ifc-lite/data';
import { RelationshipType, isSpaceLikeSpatialType, isSpatialStructureType, isStoreyLikeSpatialType } from '@ifc-lite/data';
import { aggregateParentChooser, storeyThroughWholes } from './aggregate-parent.js';

/** A storey with the spatial children it aggregates, recorded during the hierarchy walk. */
export interface SpaceClaim { storeyId: number; childNodes: SpatialNode[] }

/** The first-declared storey that contains the entity, of those `reachable` holds. */
function storeyContaining(
  id: number, entities: EntityTable, relationships: RelationshipGraph, reachable: ReadonlySet<number>,
): number | undefined {
  return relationships.inverse.getEdges(id, RelationshipType.ContainsElements)
    .find((edge) => reachable.has(edge.target) && isStoreyLikeSpatialType(entities.getTypeEnum(edge.target)))?.target;
}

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
    const storeyId = storeyContaining(child.expressId, entities, relationships, reachable);
    return storeyId === undefined ? [] : [{ storeyId, childNodes: [child] }];
  });
}

/**
 * Fills `elementToStorey` while the hierarchy is walked. An element is on the
 * storey of what it belongs to: the storey that holds it, else that of the
 * whole it is a part of. Each part is followed from its own whole only
 * (`canonicalParent`), so the storeys may be visited in any order and shared or
 * chained parts are walked once (#14614). The edited path
 * (`effectiveStoreyResolver`) climbs by the same rules.
 */
export class StoreyClaims {
  /** Parts reached from a whole that is not their own, for `claimRest`. */
  private readonly otherParts: number[] = [];

  constructor(
    private readonly entities: EntityTable,
    private readonly relationships: RelationshipGraph,
    private readonly reachable: ReadonlySet<number>,
    private readonly canonicalParent: ReadonlyMap<number, number>,
    private readonly elementToStorey: Map<number, number>,
  ) {}

  /** The first-declared storey that contains the element, of those the project holds (#4248, #4310). */
  containingStorey(elementId: number): number | undefined {
    return storeyContaining(elementId, this.entities, this.relationships, this.reachable);
  }

  /** Puts an element on the storey, with every part of it that no storey contains. */
  claim(elementId: number, storeyId: number): void {
    this.elementToStorey.set(elementId, storeyId);
    const stack = [elementId];
    while (stack.length > 0) {
      const whole = stack.pop() as number;
      for (const part of this.relationships.getRelated(whole, RelationshipType.Aggregates, 'forward')) {
        if (this.elementToStorey.has(part)) continue;
        if (this.canonicalParent.get(part) !== whole) this.otherParts.push(part);
        else {
          const containing = this.containingStorey(part);
          this.elementToStorey.set(part, containing ?? storeyId);
          // The storey that contains a part puts it there with its own parts.
          if (containing === undefined) stack.push(part);
        }
      }
    }
  }

  /**
   * A space nested in a space a storey aggregates is on that storey (#14643),
   * and so is an element any of them holds, with its parts. It runs once every
   * storey has been visited so what a storey holds itself always wins. An
   * element reached through spaces on several storeys (a malformed file) goes to
   * the lowest storey express id, the same rule as `claim_through_spaces` in the
   * Rust data model. A space has one parent in the tree
   * (`computeCanonicalParent`), so it is only ever reached from the storey it is
   * shown under.
   */
  claimThroughSpaces(spaceClaims: SpaceClaim[]): void {
    spaceClaims.sort((a, b) => a.storeyId - b.storeyId);
    for (const { storeyId, childNodes } of spaceClaims) {
      const stack: SpatialNode[] = [];
      for (let i = childNodes.length - 1; i >= 0; i--) stack.push(childNodes[i]);
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (!isSpaceLikeSpatialType(node.type)) continue;
        if (!this.elementToStorey.has(node.expressId)) this.elementToStorey.set(node.expressId, storeyId);
        for (const elementId of node.elements) {
          if (!this.elementToStorey.has(elementId)) this.claim(elementId, storeyId);
        }
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      }
    }
    this.claimRest();
  }

  /** A part whose own whole is on no storey takes that of the first other whole, as declared, that is on one. */
  private claimRest(): void {
    const chooseWhole = aggregateParentChooser((id) =>
      this.relationships.inverse.getEdges(id, RelationshipType.Aggregates).map((edge) => edge.target));
    const storeyOf = storeyThroughWholes((id) => this.elementToStorey.get(id), (id) => {
      const { parent, others } = chooseWhole(id);
      return parent === undefined ? [] : [parent, ...others].filter((whole) => !isSpatialStructureType(this.entities.getTypeEnum(whole)));
    });
    // A claim can add parts to the list while it is read.
    for (const partId of this.otherParts) {
      const storeyId = this.elementToStorey.has(partId) ? undefined : storeyOf(partId);
      if (storeyId !== undefined) this.claim(partId, storeyId);
    }
  }
}
