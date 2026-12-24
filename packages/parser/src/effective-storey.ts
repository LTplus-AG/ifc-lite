/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpaceLikeSpatialTypeName, isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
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

  const isStorey = (id: number) => isStoreyLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));
  const isSpace = (id: number) => isSpaceLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));

  const edges = effectiveSpatialEdges(store, context);
  /**
   * The ONE parent `id` has in the tree, as in the parsed one
   * (`computeCanonicalParent`): the aggregation it belongs to, else the first
   * containment.
   */
  const treeParent = (id: number): number | undefined => edges.wholeOf(id) ?? edges.containers(id)[0];
  /** The first node from `id` up the tree that `found` accepts, remembered for every node passed. */
  const climber = (found: (id: number) => boolean, up: (id: number) => number | undefined = treeParent) => {
    const known = new Map<number, number | undefined>();
    return (start: number): number | undefined => {
      const climbed = new Set<number>();
      let id: number | undefined = start;
      while (id !== undefined && !known.has(id) && !climbed.has(id) && !found(id)) {
        climbed.add(id);
        id = up(id);
      }
      const answer = id === undefined || climbed.has(id) ? undefined : known.has(id) ? known.get(id) : id;
      for (const passed of climbed) known.set(passed, answer);
      return answer;
    };
  };
  // A partly loaded model has a stand-in root; any IfcProject of the file is its project then.
  const isProjectType = (id: number) => normalizeIfcTypeName(context.typeName(id)) === 'IfcProject';
  const rootId = spatial.project.expressId;
  const projectOf = climber(isProjectType(rootId) ? (id) => id === rootId : isProjectType);
  /** Only a storey the project holds counts, as in the parsed model (#4310). */
  const inProject = (storeyId: number) => projectOf(storeyId) !== undefined;
  /** A space that is part of the building, say, is on the first storey that contains it, as in `storeyContaining`. */
  const nearestStorey = climber(isStorey, (id) => {
    const parent = treeParent(id);
    if (parent === undefined || !isSpace(id) || isSpace(parent) || isStorey(parent)) return parent;
    return edges.containers(id).find((container) => isStorey(container) && inProject(container)) ?? parent;
  });
  const storeyOfSpace = (spaceId: number): number | undefined => {
    const storeyId = nearestStorey(spaceId);
    return storeyId !== undefined && inProject(storeyId) ? storeyId : undefined;
  };

  return (expressId) => {
    if (context.isDeleted(expressId)) return undefined;
    if (isSpace(expressId)) return storeyOfSpace(expressId);
    const reached = [expressId];
    const known = new Set(reached);
    const reach = (id: number) => { if (!known.has(id)) { known.add(id); reached.push(id); } };
    /** Other wholes that name a part: they count only when its own one leads to no storey. */
    let otherWholes: number[] = [];
    let at = 0;
    // A storey reached without passing a space wins. Through spaces on several
    // storeys (a malformed file) the lowest express id does. Both are the rules
    // `StoreyClaims` applies to the parsed model.
    let throughSpaces: number | undefined;
    const reachSpace = (spaceId: number) => {
      const storeyId = storeyOfSpace(spaceId);
      if (storeyId !== undefined) throughSpaces = Math.min(storeyId, throughSpaces ?? storeyId);
    };
    while (at < reached.length) {
      for (; at < reached.length; at++) {
        const id = reached[at];
        const containers = edges.containers(id);
        for (const container of containers) {
          if (isSpace(container)) reachSpace(container);
          else if (!isStorey(container)) reach(container);
          else if (inProject(container)) return container;
        }
        const whole = edges.wholeOf(id);
        if (whole === undefined) continue;
        otherWholes.push(...edges.wholes(id).filter((other) => other !== whole));
        if (!isStorey(whole) && !isSpace(whole)) reach(whole);
        // A storey or space holds what it aggregates only if nothing contains it.
        else if (containers.length > 0) continue;
        else if (isSpace(whole)) reachSpace(whole);
        else if (!isStorey(id) && inProject(whole)) return whole;
      }
      if (throughSpaces !== undefined) return throughSpaces;
      for (const whole of otherWholes) if (!isStorey(whole) && !isSpace(whole)) reach(whole);
      otherWholes = [];
    }
    return undefined;
  };
}
