/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { edgeSurvives, RelationshipType } from '@ifc-lite/data';
import { aggregateParentChooser } from './aggregate-parent.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { EffectiveSpatialContext } from './effective-spatial-members.js';

type Neighbours = (id: number) => number[];

/** Who holds what in an edited session: the parsed edges still in force, then the queued ones, live ends only. */
export interface EffectiveSpatialEdges {
  /** IfcRelContainedInSpatialStructure: what a container contains, and what contains an entity. */
  contents: Neighbours;
  containers: Neighbours;
  /** IfcRelAggregates and IfcRelNests: the parts of a whole, and the wholes of a part. */
  parts: Neighbours;
  wholes: Neighbours;
  /** The one whole a part belongs to when several name it, as in the parsed tree. */
  wholeOf: (id: number) => number | undefined;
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
  const wholes = neighbours('inverse', DECOMPOSITION, queued.wholes);
  const chooseWhole = aggregateParentChooser(wholes);
  return {
    contents: neighbours('forward', CONTAINMENT, queued.contents),
    containers: neighbours('inverse', CONTAINMENT, queued.containers),
    parts: neighbours('forward', DECOMPOSITION, queued.parts),
    wholes,
    wholeOf: (id) => chooseWhole(id).parent,
  };
}
