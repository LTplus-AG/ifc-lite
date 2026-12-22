/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { effectiveSpatialEdges } from './effective-spatial-edges.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';
import { normalizeIfcTypeName } from './ifc-schema.js';

/** Resolve a product's containing storey after queued containment and aggregate edits. */
export function effectiveStoreyId(
  store: IfcDataStore,
  expressId: number,
  context?: EffectiveSpatialContext | null,
): number | undefined {
  // A deleted product has no storey; answer before building the edited parent maps.
  if (context?.isDeleted(expressId)) return undefined;
  return effectiveStoreyResolver(store, context)(expressId);
}

/**
 * `effectiveStoreyId` for many products under one context: the edited parent
 * maps are built once, not per product. The resolver reads the context's
 * relationships when it is made, so make a new one after further edits.
 */
export function effectiveStoreyResolver(
  store: IfcDataStore,
  context?: EffectiveSpatialContext | null,
): (expressId: number) => number | undefined {
  const spatial = store.spatialHierarchy;
  if (!spatial) return () => undefined;
  if (!context) return (expressId) => spatial.elementToStorey.get(expressId);

  const isStorey = (id: number) => !context.isDeleted(id)
    && isStoreyLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));
  const edges = effectiveSpatialEdges(store, context);

  return (expressId) => {
    if (context.isDeleted(expressId)) return undefined;
    const queue = [expressId];
    const visited = new Set<number>(queue);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor];
      if (context.isDeleted(id)) continue;
      for (const parent of edges.containers(id)) {
        if (isStorey(parent)) return parent;
        if (!visited.has(parent)) {
          visited.add(parent);
          queue.push(parent);
        }
      }
      for (const parent of edges.wholes(id)) {
        // A spatial child a storey aggregates (IfcSpace, IfcSpatialZone) is on
        // that storey — the rule `elementToStorey` applies to the parsed model
        // (#1075), which this edited-model path must agree with.
        if (isStorey(parent) && !isStorey(id)) return parent;
        if (!visited.has(parent)) {
          visited.add(parent);
          queue.push(parent);
        }
      }
    }
    return undefined;
  };
}
