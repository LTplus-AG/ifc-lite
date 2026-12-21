/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpatialStructureTypeName, RelationshipType, type SpatialNode } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import type { AggregationRelationships } from '@/utils/aggregation';

const { Aggregates, ContainsElements } = RelationshipType;

function parsedParents(root: SpatialNode | undefined): Map<number, number> {
  const parents = new Map<number, number>();
  const stack = root ? [root] : [];
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (const child of node.children ?? []) {
      if (parents.has(child.expressId)) continue;
      parents.set(child.expressId, node.expressId);
      stack.push(child);
    }
  }
  return parents;
}

/**
 * The spatial containers directly under one container in an edited session
 * (#14240), given the ones the parsed tree lists there.
 *
 * Same rule as the parser's `computeCanonicalParent`: a container has one
 * parent, IfcRelAggregates wins over IfcRelContainedInSpatialStructure (#1075),
 * and the first declared wins a tie. A parent the parsed tree chose keeps the
 * child for as long as the session still relates them.
 */
export function effectiveSpatialChildren(
  store: IfcDataStore,
  view: MutablePropertyView,
  relationships: AggregationRelationships,
): (containerId: number, parsed: readonly number[]) => number[] {
  let parsedParent: Map<number, number> | undefined;
  const parentOf = (child: number): number | undefined => {
    const aggregating = relationships.getRelated(child, Aggregates, 'inverse');
    const parents = aggregating.length ? aggregating : relationships.getRelated(child, ContainsElements, 'inverse');
    if (parents.length < 2) return parents[0];
    parsedParent ??= parsedParents(store.spatialHierarchy?.project);
    const chosen = parsedParent.get(child);
    return chosen !== undefined && parents.includes(chosen) ? chosen : parents[0];
  };
  const namedInSource = (parent: number, child: number) => [Aggregates, ContainsElements]
    .some(type => store.relationships.inverse.getEdges(child, type).some(edge => edge.target === parent));

  return (id, parsed) => {
    if (view.isDeleted(id)) return [];
    const listed = new Set(parsed);
    const related = [Aggregates, ContainsElements].flatMap(type => relationships.getRelated(id, type, 'forward'));
    return [...new Set([...parsed, ...related])].filter(child => {
      if (view.isDeleted(child)) return false;
      const parent = parentOf(child);
      // A partial source can nest containers with no relationship behind them.
      if (parent === undefined) return listed.has(child) && !namedInSource(id, child);
      if (parent !== id) return false;
      const type = effectiveContextType(store, view, child);
      return isSpatialStructureTypeName(type) && type !== 'IfcProject';
    });
  };
}
