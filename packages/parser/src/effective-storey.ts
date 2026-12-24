/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, isSpaceLikeSpatialTypeName, isStoreyLikeSpatialTypeName, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';
import { normalizeIfcTypeName } from './ifc-schema.js';

/** The relationships a product reaches its storey through, in the order they are tried. */
const PARENT_RELATIONS = [RelationshipType.ContainsElements, RelationshipType.Aggregates] as const;
type ParentRelation = (typeof PARENT_RELATIONS)[number];
/** Nesting counts as aggregation: the parser files `IfcRelNests` under `Aggregates` too (`REL_TYPE_MAP`). */
const RELATION_TYPES: ReadonlyMap<string, ParentRelation> = new Map<string, ParentRelation>([
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', RelationshipType.ContainsElements],
  ['IFCRELAGGREGATES', RelationshipType.Aggregates],
  ['IFCRELNESTS', RelationshipType.Aggregates],
]);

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

  const superseded = (id: number) => context.isDeleted(id)
    || context.relationships.supersededSourceIds.has(id);
  const isStorey = (id: number) => isStoreyLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));
  const isSpace = (id: number) => isSpaceLikeSpatialTypeName(normalizeIfcTypeName(context.typeName(id)));

  const queuedParents = new Map<ParentRelation, Map<number, number[]>>(
    PARENT_RELATIONS.map((type) => [type, new Map<number, number[]>()]),
  );
  for (const relation of context.relationships.relationships) {
    const type = RELATION_TYPES.get(relation.relationshipType.toUpperCase());
    const parents = type === undefined ? undefined : queuedParents.get(type);
    if (!parents) continue;
    for (const id of relation.related) parents.set(id, [...(parents.get(id) ?? []), ...relation.relating]);
  }
  /** Live parents of `id` through one relationship type: source edges in file order, then queued ones. */
  const parentsOf = (id: number, type: ParentRelation): number[] => {
    const edges = store.relationships.inverse.getEdges(id, type);
    // A graph that files a nesting only as `Nests` counts as well (#9352).
    const nested = type === RelationshipType.Aggregates ? store.relationships.inverse.getEdges(id, RelationshipType.Nests) : [];
    const parents = [...edges, ...nested].filter((edge) => edgeSurvives(edge, superseded)).map((edge) => edge.target);
    return [...new Set([...parents, ...(queuedParents.get(type)?.get(id) ?? [])])].filter((parent) => !context.isDeleted(parent));
  };

  const loopOf = aggregationLoops((id) => parentsOf(id, RelationshipType.Aggregates));
  /**
   * The ONE parent `id` has in the tree, as in the parsed one
   * (`computeCanonicalParent`): the first-declared aggregation that closes no
   * cycle, else the first containment.
   */
  const treeParent = (id: number): number | undefined => {
    const aggregators = parentsOf(id, RelationshipType.Aggregates);
    return aggregators.length > 1
      ? aggregators.find((parent) => loopOf(parent) !== loopOf(id)) ?? aggregators[0]
      : aggregators[0] ?? parentsOf(id, RelationshipType.ContainsElements)[0];
  };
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
  const isProject = isProjectType(rootId) ? (id: number) => id === rootId : isProjectType;
  /**
   * Only a storey the project holds counts, as in the parsed model (#4310), or
   * one whose live parents end at a record the session created: that one is
   * still being built, or its link has not arrived (a shared room). So when the
   * building of a storey is deleted, a storey the session created counts and one
   * of the file does not. That is intended: the file's would be loose after
   * saving and reopening. A chain that ends in a loop never counts.
   */
  const anchorOf = climber((id) => isProject(id) || (context.isCreated?.(id) === true && treeParent(id) === undefined));
  const inProject = (storeyId: number) => anchorOf(storeyId) !== undefined;
  /** A space that is part of the building, say, is on the first storey that contains it, as in `storeyContaining`. */
  const nearestStorey = climber(isStorey, (id) => {
    const parent = treeParent(id);
    if (parent === undefined || !isSpace(id) || isSpace(parent) || isStorey(parent)) return parent;
    return parentsOf(id, RelationshipType.ContainsElements).find((container) => isStorey(container) && inProject(container)) ?? parent;
  });
  const storeyOfSpace = (spaceId: number): number | undefined => {
    const storeyId = nearestStorey(spaceId);
    return storeyId !== undefined && inProject(storeyId) ? storeyId : undefined;
  };

  return (expressId) => {
    if (context.isDeleted(expressId)) return undefined;
    if (isSpace(expressId)) return storeyOfSpace(expressId);
    // A storey reached without passing a space wins. Through spaces on several
    // storeys (a malformed file) the lowest express id does, the rule
    // `claimThroughSpaces` applies to the parsed model.
    let throughSpaces: number | undefined;
    const reached = new Set([expressId]);
    for (const id of reached) {
      for (const type of PARENT_RELATIONS) {
        for (const parent of parentsOf(id, type)) {
          if (isStorey(parent) && (type === RelationshipType.ContainsElements || !isStorey(id))) {
            if (inProject(parent)) return parent;
            continue;
          }
          if (!isSpace(parent)) {
            reached.add(parent);
            continue;
          }
          const storeyId = storeyOfSpace(parent);
          if (storeyId !== undefined) throughSpaces = Math.min(storeyId, throughSpaces ?? storeyId);
        }
      }
    }
    return throughSpaces;
  };
}

/**
 * Names the aggregation loop a node is on: two nodes get the same answer only
 * when each is above the other, so a parent on its child's loop is one that
 * closes a cycle. Tarjan's strongly connected components without recursion; a
 * node is walked once however many are asked about.
 */
function aggregationLoops(parentsOf: (id: number) => readonly number[]): (id: number) => number {
  const loop = new Map<number, number>();
  const order = new Map<number, number>();
  /** The earliest-visited node known to be on the same loop, as its visit number. */
  const low = new Map<number, number>();
  const open: number[] = [];
  const visit = (id: number) => {
    order.set(id, order.size);
    low.set(id, order.get(id)!);
    open.push(id);
    return { id, parents: parentsOf(id), next: 0 };
  };
  const reachesBackTo = (id: number, position: number) => low.set(id, Math.min(low.get(id)!, position));
  return (start) => {
    const path = order.has(start) ? [] : [visit(start)];
    while (path.length > 0) {
      const step = path[path.length - 1];
      if (step.next < step.parents.length) {
        const parent = step.parents[step.next++];
        if (!order.has(parent)) path.push(visit(parent));
        else if (!loop.has(parent)) reachesBackTo(step.id, order.get(parent)!);
        continue;
      }
      path.pop();
      if (path.length > 0) reachesBackTo(path[path.length - 1].id, low.get(step.id)!);
      if (low.get(step.id) !== order.get(step.id)) continue;
      for (let id = -1; id !== step.id;) {
        id = open.pop()!;
        loop.set(id, step.id);
      }
    }
    return loop.get(start)!;
  };
}
