/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpatialStructureTypeName, RelationshipType, type SpatialNode } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import type { AggregationRelationships } from '@/utils/aggregation';
import { ownedAggregationRelationships, spatialEditKey } from '@/utils/entity-ownership';
import { indexSpatialNodes } from '@/components/viewer/hierarchy/spatialElements';

const { Aggregates, ContainsElements } = RelationshipType;

const nodesByView = new WeakMap<MutablePropertyView, { root: SpatialNode; revision: number; nodes: ReadonlyMap<number, SpatialNode> }>();

/** The parsed tree's nodes by id, indexed once per edit: a room drawn in the
 * app is added to that tree in place, and undo takes it out again. */
export function parsedSpatialNodes(root: SpatialNode, view: MutablePropertyView): ReadonlyMap<number, SpatialNode> {
  const revision = view.getMutationRevision();
  let known = nodesByView.get(view);
  if (known?.root !== root || known.revision !== revision) nodesByView.set(view, known = { root, revision, nodes: indexSpatialNodes(root) });
  return known.nodes;
}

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
 *
 * A container the parsed tree lists stays one whatever class it has now, so
 * retyping it does not hide everything below it (#14441).
 */
export function effectiveSpatialChildren(
  store: IfcDataStore,
  view: MutablePropertyView,
  relationships: AggregationRelationships,
): (containerId: number, parsed: readonly number[]) => number[] {
  let parsedParent: Map<number, number> | undefined;
  const parentOf = (child: number): number | undefined => {
    // Naming itself as a parent places a container nowhere.
    const parentsBy = (type: RelationshipType) => relationships.getRelated(child, type, 'inverse').filter(id => id !== child);
    const aggregating = parentsBy(Aggregates);
    const parents = aggregating.length ? aggregating : parentsBy(ContainsElements);
    if (parents.length < 2) return parents[0];
    parsedParent ??= parsedParents(store.spatialHierarchy?.project);
    const chosen = parsedParent.get(child);
    return chosen !== undefined && parents.includes(chosen) ? chosen : parents[0];
  };
  const namedInSource = (parent: number, child: number) => [Aggregates, ContainsElements]
    .some(type => store.relationships.inverse.getEdges(child, type).some(edge => edge.target === parent));

  const project = store.spatialHierarchy?.project;
  const isContainer = (child: number) => {
    if (child === project?.expressId) return false; // The root stays the root, even retyped.
    if (project && parsedSpatialNodes(project, view).has(child)) return true;
    const type = effectiveContextType(store, view, child);
    return isSpatialStructureTypeName(type) && type !== 'IfcProject';
  };

  return (id, parsed) => {
    if (view.isDeleted(id)) return [];
    const listed = new Set(parsed);
    const related = [Aggregates, ContainsElements].flatMap(type => relationships.getRelated(id, type, 'forward'));
    return [...new Set([...parsed, ...related])].filter(child => {
      if (view.isDeleted(child)) return false;
      // Most contained ids are products: rule them out before looking up parents.
      if (!listed.has(child) && !isContainer(child)) return false;
      const parent = parentOf(child);
      // A partial source can nest containers with no relationship behind them.
      if (parent === undefined) return listed.has(child) && !namedInSource(id, child);
      return parent === id && isContainer(child);
    });
  };
}

type SpatialStructure = ReadonlyMap<number, readonly number[]>;
const structures = new WeakMap<MutablePropertyView, { root: SpatialNode; graph: IfcDataStore['relationships']; key: string; changed: SpatialStructure }>();

/**
 * The containers whose spatial children differ from the parsed tree in this
 * session, reachable from the project, with their current children (#14428).
 * Empty when no edit changed the structure. The walk visits every contained
 * element, so an edit that cannot move a container reuses the last answer.
 */
export function sessionSpatialStructure(
  store: IfcDataStore,
  view: MutablePropertyView,
): SpatialStructure {
  const changed = new Map<number, readonly number[]>();
  const root = store.spatialHierarchy?.project;
  const relationships = ownedAggregationRelationships(store, view);
  if (!root || !relationships) return changed;
  const key = spatialEditKey(store, view);
  const known = structures.get(view);
  if (known?.root === root && known.graph === store.relationships && known.key === key) return known.changed;
  const nodes = parsedSpatialNodes(root, view);
  const childrenOf = effectiveSpatialChildren(store, view, relationships);
  // Each container is placed once, so the result is a tree whatever the edits relate.
  const placed = new Set([root.expressId]);
  const stack = [root.expressId];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    const parsed = (nodes.get(id)?.children ?? []).map(child => child.expressId);
    const children = childrenOf(id, parsed).filter(child => !placed.has(child));
    if (children.length !== parsed.length || children.some((child, i) => child !== parsed[i])) changed.set(id, children);
    for (const child of children) {
      placed.add(child);
      stack.push(child);
    }
  }
  structures.set(view, { root, graph: store.relationships, key, changed });
  return changed;
}
