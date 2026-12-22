/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpatialStructureTypeName } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveRelationshipOverlay } from './effective-relationship-overlay.js';
import { effectiveSpatialEdges } from './effective-spatial-edges.js';
import { normalizeIfcTypeName } from './ifc-schema.js';
import { chooseAggregateParent } from './spatial-hierarchy-canonical-parent.js';

export interface EffectiveSpatialContext {
  relationships: EffectiveRelationshipOverlay;
  isDeleted(expressId: number): boolean;
  typeName(expressId: number): string;
}

/** Direct non-spatial members of one container, in source-edge then queued-edge order:
 * what it contains, then what it aggregates and nothing contains (#14614).
 * The parsed hierarchy remains the fast path for a session without edits. */
export function effectiveSpatialMemberIds(
  store: IfcDataStore,
  containerId: number,
  context?: EffectiveSpatialContext | null,
): number[] {
  const hierarchy = store.spatialHierarchy;
  if (!hierarchy || context?.isDeleted(containerId)) return [];
  if (!context) {
    return hierarchy.byStorey.get(containerId)
      ?? hierarchy.byBuilding.get(containerId)
      ?? hierarchy.bySite.get(containerId)
      ?? hierarchy.bySpace.get(containerId)
      ?? [];
  }

  const edges = effectiveSpatialEdges(store, context);
  const isSpatial = (type: string) => isSpatialStructureTypeName(normalizeIfcTypeName(type));
  // @raw-entity-enumeration-ok the parsed class of one live entity; its current class is read below
  const parsedType = (id: number) => store.entityIndex?.byId?.get(id)?.type ?? '';
  // What the container aggregates directly and nothing contains is a member too,
  // by the rule of the parsed tree (`SpatialHierarchyBuilder`, #14614). A part
  // that was parsed as a container keeps its place in the tree when it is retyped.
  const aggregated = edges.parts(containerId).filter((id) => edges.containers(id).length === 0
    && !isSpatial(parsedType(id))
    && chooseAggregateParent(id, edges.wholes(id), edges.parts)?.parent === containerId);
  return [...new Set([...edges.contents(containerId), ...aggregated])]
    .filter((id) => !isSpatial(context.typeName(id)));
}
