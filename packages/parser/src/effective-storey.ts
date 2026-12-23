/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, isSpaceLikeSpatialTypeName, isStoreyLikeSpatialTypeName, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';
import { normalizeIfcTypeName } from './ifc-schema.js';

/** The relationships a product reaches its storey through, in the order they are tried. */
const PARENT_RELATIONS = [
  RelationshipType.ContainsElements, RelationshipType.Aggregates, RelationshipType.Nests,
] as const;
type ParentRelation = (typeof PARENT_RELATIONS)[number];
const RELATION_TYPES: ReadonlyMap<string, ParentRelation> = new Map<string, ParentRelation>([
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', RelationshipType.ContainsElements],
  ['IFCRELAGGREGATES', RelationshipType.Aggregates],
  ['IFCRELNESTS', RelationshipType.Nests],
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
  const parentsOf = (id: number, type: ParentRelation): number[] => [
    ...store.relationships.inverse.getEdges(id, type)
      .filter((edge) => edgeSurvives(edge, superseded)).map((edge) => edge.target),
    ...(queuedParents.get(type)?.get(id) ?? []),
  ].filter((parent) => !context.isDeleted(parent));

  const isAggregatedUnder = (id: number, ancestor: number): boolean => {
    const reached = new Set([id]);
    // A Set visits the members added while it is iterated, each once.
    for (const current of reached) {
      if (current === ancestor) return true;
      for (const parent of parentsOf(current, RelationshipType.Aggregates)) reached.add(parent);
    }
    return false;
  };
  /**
   * The storey of an IfcSpace / IfcSpatialZone, climbing through ONE parent per
   * step as the parsed tree does (`computeCanonicalParent`): the first-declared
   * aggregation that closes no cycle, else the first containment.
   */
  const storeyOfSpace = (spaceId: number): number | undefined => {
    const climbed = new Set<number>();
    let id: number | undefined = spaceId;
    while (id !== undefined && !climbed.has(id)) {
      if (isStorey(id)) return id;
      climbed.add(id);
      const child: number = id;
      const aggregators = parentsOf(child, RelationshipType.Aggregates);
      id = aggregators.length > 1
        ? aggregators.find((parent) => !isAggregatedUnder(parent, child)) ?? aggregators[0]
        : aggregators[0] ?? parentsOf(child, RelationshipType.ContainsElements)[0];
    }
    return undefined;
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
          if (isStorey(parent) && (type === RelationshipType.ContainsElements || !isStorey(id))) return parent;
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
