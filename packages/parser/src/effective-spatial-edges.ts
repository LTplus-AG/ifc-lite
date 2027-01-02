/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, IFC_ENTITY_NAMES, RelationshipType, spatialRoots } from '@ifc-lite/data';
import { aggregateParentChooser } from './aggregate-parent.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';

/** Lightweight canonical EXPRESS name lookup over `IFC_ENTITY_NAMES` without pulling full schema tables into boot. */
export function canonicalEntityName(type: string): string {
  const upper = type.toUpperCase();
  return Object.prototype.hasOwnProperty.call(IFC_ENTITY_NAMES, upper) ? IFC_ENTITY_NAMES[upper] : type;
}

type Neighbours = (id: number) => number[];

/** Who holds what in an edited session: the parsed edges still in force, then the queued ones, live ends only. */
export interface EffectiveSpatialEdges {
  /** IfcRelContainedInSpatialStructure: what a container contains, and what contains an entity. */
  contents: Neighbours;
  containers: Neighbours;
  /** IfcRelAggregates and IfcRelNests: the parts of a whole. */
  parts: Neighbours;
  /** The one whole a part belongs to when several name it, as in the parsed tree. */
  wholeOf: (id: number) => number | undefined;
  /** That whole, then the others that are not a part of it themselves, in declared order. */
  wholes: Neighbours;
  /** The ONE parent an entity has in the tree (`computeCanonicalParent`): its whole, else the first that contains it. */
  treeParent: (id: number) => number | undefined;
  /** Whether the project holds a container: one it does not is no place for an element, as in the parsed model (#4310). */
  inProject: (containerId: number) => boolean;
}

/** The first node from `id` up the tree that `found` accepts, remembered for every node passed. */
export function treeClimber(
  found: (id: number) => boolean, up: (id: number) => number | undefined,
): (id: number) => number | undefined {
  const known = new Map<number, number | undefined>();
  return (start) => {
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
}

const CONTAINMENT = [RelationshipType.ContainsElements];
const DECOMPOSITION = [RelationshipType.Aggregates, RelationshipType.Nests];

/** Reads the context's relationships once, here; make new edges after further edits. */
export function effectiveSpatialEdges(store: IfcDataStore, context: EffectiveSpatialContext): EffectiveSpatialEdges {
  const superseded = (id: number) => context.isDeleted(id)
    || context.relationships.supersededSourceIds.has(id);
  const queued = {
    contents: new Map<number, number[]>(), containers: new Map<number, number[]>(),
    parts: new Map<number, number[]>(), wholes: new Map<number, number[]>(),
  };
  const append = (map: Map<number, number[]>, key: number, value: number) => {
    const row = map.get(key);
    if (row) row.push(value); else map.set(key, [value]);
  };
  for (const relation of context.relationships.relationships) {
    const type = relation.relationshipType.toUpperCase();
    const contains = type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE';
    if (!contains && type !== 'IFCRELAGGREGATES' && type !== 'IFCRELNESTS') continue;
    for (const parent of relation.relating) {
      for (const child of relation.related) {
        append(contains ? queued.contents : queued.parts, parent, child);
        append(contains ? queued.containers : queued.wholes, child, parent);
      }
    }
  }
  const neighbours = (direction: 'forward' | 'inverse', types: readonly RelationshipType[], authored: ReadonlyMap<number, readonly number[]>): Neighbours =>
    (id) => {
      const source = types.flatMap((type) => store.relationships[direction].getEdges(id, type))
        .filter((edge) => edgeSurvives(edge, superseded)).map((edge) => edge.target);
      return [...new Set([...source, ...(authored.get(id) ?? [])])].filter((other) => !context.isDeleted(other));
    };
  const containers = neighbours('inverse', CONTAINMENT, queued.containers);
  const chooseWhole = aggregateParentChooser(neighbours('inverse', DECOMPOSITION, queued.wholes));
  const wholeOf = (id: number) => chooseWhole(id).parent;
  const treeParent = (id: number) => wholeOf(id) ?? containers(id)[0];
  // A partly loaded model has a stand-in root; any IfcProject of the file is its project then.
  const isProjectType = (id: number) => canonicalEntityName(context.typeName(id)) === 'IfcProject';
  const rootIds = new Set(spatialRoots(store.spatialHierarchy).map((root) => root.expressId));
  const isProject = rootIds.size > 0 && [...rootIds].every(isProjectType) ? (id: number) => rootIds.has(id) : isProjectType;
  /**
   * Only a storey the project holds counts, as in the parsed model (#4310), or
   * one whose live parents end at a record the session created: that one is
   * still being built, or its link has not arrived (a shared room). So when the
   * building of a storey is deleted, a storey the session created counts and one
   * of the file does not. That is intended: the file's would be loose after
   * saving and reopening. A chain that ends in a loop never counts.
   */
  const anchorOf = treeClimber((id) => isProject(id) || (context.isCreated?.(id) === true && treeParent(id) === undefined), treeParent);
  return {
    contents: neighbours('forward', CONTAINMENT, queued.contents),
    containers,
    parts: neighbours('forward', DECOMPOSITION, queued.parts),
    wholeOf,
    wholes: (id) => {
      const { parent, others } = chooseWhole(id);
      return parent === undefined ? [] : [parent, ...others];
    },
    treeParent,
    inProject: (containerId) => anchorOf(containerId) !== undefined,
  };
}
