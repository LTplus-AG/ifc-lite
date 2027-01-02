/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  collectAggregatedDescendants, collectSpatialAncestors, isSpatialStructureTypeName,
  RelationshipType as Rel, type DecompositionRelationships,
} from '@ifc-lite/data';
import type { Problem } from '../types/model.js';
import type { Key } from './ids.js';
import type { State } from './opened-file.js';

/** How the elements of a model belong together, by their number inside. Every answer covers all depths and names nothing twice. */
export interface Tree {
  /** All pieces a whole is put together from, without the whole. Empty = it isn't a whole. */
  pieces(key: Key): readonly Key[];
  /** The wholes an element belongs to, nearest first. */
  wholes(key: Key): readonly Key[];
  /** Everything that stands in a storey, room, building or site, with pieces and with what sits in its rooms. */
  within(key: Key): readonly Key[];
  /** What it sits in: an element, a room, a storey or a building. null = in nothing. */
  parent(key: Key): Key | null;
  /** The storey it stands in, also if only its whole or its room says so. */
  storey(key: Key): Key | null;
  /** For example a ring, where two elements contain each other. */
  readonly problems: readonly Problem[];
}

const trees = new WeakMap<State, Tree>();
// A value-only edit can share the relationship graph. Only share resolved
// answers if the object membership is unchanged too (new ids can repair broken links).
const shared = new WeakMap<State['store']['relationships'], WeakMap<State['ids'], Tree>>();

/** Find the strongly connected components of the containment graph. Only parents
 * can be in a ring. Keep the two passes iterative, even on long nested assemblies. */
function rings(children: Map<Key, Key[]>, parents: (key: Key) => Key[]): Key[][] {
  const seen = new Set<Key>();
  const order: Key[] = [];
  const result: Key[][] = [];
  for (const root of children.keys()) {
    if (seen.has(root)) continue;
    const stack = [{ key: root, next: 0 }];
    seen.add(root);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = children.get(top.key)![top.next++];
      if (next === undefined) {
        order.push(top.key);
        stack.pop();
      } else if (!seen.has(next)) {
        seen.add(next);
        stack.push({ key: next, next: 0 });
      }
    }
  }
  for (const key of order.reverse()) {
    if (!seen.delete(key)) continue;
    const group = [key];
    for (let i = 0; i < group.length; i++) {
      for (const parent of parents(group[i])) if (seen.delete(parent)) group.push(parent);
    }
    if (group.length > 1 || children.get(key)!.includes(key)) result.push(group);
  }
  return result;
}

function buildTree({ store, ids }: State): Tree {
  const { relationships, entities } = store;
  const spatial = (key: Key) => isSpatialStructureTypeName(entities.getTypeName(key));
  const exists = (key: Key) => ids.id(key) !== undefined;
  const related = (key: Key, type: Rel, direction: 'forward' | 'inverse') =>
    relationships.getRelated(key, type, direction).filter(exists);
  const parents = (key: Key) => [
    ...related(key, Rel.Aggregates, 'inverse'), ...related(key, Rel.ContainsElements, 'inverse'),
  ];
  // Aggregation serves two purposes in IFC. A building is not a physical
  // assembly of storeys. A flight, on the other hand, is a piece of a stair.
  const pieces: DecompositionRelationships = {
    getRelated(key, type, direction) {
      if (type !== Rel.Aggregates || spatial(key)) return [];
      return related(key, type, direction).filter((other) => !spatial(other));
    },
  };
  const contents: DecompositionRelationships = {
    getRelated: (key) => [...related(key, Rel.Aggregates, 'forward'), ...related(key, Rel.ContainsElements, 'forward')],
  };
  const problems: Problem[] = [];
  const branches = new Map<Key, Key[]>();
  const { forward } = relationships;
  for (const [key, start] of forward.offsets) {
    const end = start + (forward.counts.get(key) ?? 0);
    for (let i = start; i < end; i++) {
      const type = forward.edgeTypes[i];
      if (type !== Rel.Aggregates && type !== Rel.ContainsElements) continue;
      const child = forward.edgeTargets[i];
      if (!exists(key) || !exists(child)) {
        const known = [ids.id(key), ids.id(child)].filter((id): id is string => id !== undefined);
        problems.push({ code: 'not-read', ids: known, message: `Cannot follow the relationship from #${key} to #${child}.` });
        continue;
      }
      if (!branches.has(key)) branches.set(key, []);
      if (forward.hasAnyEdges(child)) branches.get(key)!.push(child);
    }
  }
  for (const [key, children] of branches) branches.set(key, children.filter((child) => branches.has(child)));
  for (const group of rings(branches, parents)) {
    problems.push({ code: 'unclear', ids: group.map((key) => ids.id(key)!), message: 'These elements contain one another in a cycle.' });
  }

  const storeys = new Map<Key, Key | null>();
  return {
    pieces: (key) => collectAggregatedDescendants(pieces, key),
    wholes: (key) => collectSpatialAncestors(pieces, key),
    within: (key) => collectAggregatedDescendants(contents, key),
    parent: (key) => parents(key)[0] ?? null,
    storey(key) {
      const cached = storeys.get(key);
      if (cached !== undefined) return cached;
      const storey = collectSpatialAncestors(relationships, key)
        .find((ancestor) => entities.getTypeName(ancestor) === 'IfcBuildingStorey') ?? null;
      storeys.set(key, storey);
      return storey;
    },
    problems,
  };
}

/** The same tree for everybody, built once for each state. */
export async function treeOf(state: State): Promise<Tree> {
  let tree = trees.get(state);
  if (!tree) {
    const { relationships } = state.store;
    let tables = shared.get(relationships);
    if (!tables) {
      tables = new WeakMap();
      shared.set(relationships, tables);
    }
    tree = tables.get(state.ids) ?? buildTree(state);
    tables.set(state.ids, tree);
    for (const problem of tree.problems) state.reports.add(problem);
    trees.set(state, tree);
  }
  return tree;
}
