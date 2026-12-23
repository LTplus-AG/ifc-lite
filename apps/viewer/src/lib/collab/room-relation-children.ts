/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The place in the tree of an element added to a shared room (#14699).
 *
 * The owner's seed puts the file's own elements under their storey as IFCX `children`. An element added later arrives
 * with its `IfcRelContainedInSpatialStructure` or `IfcRelAggregates` record instead, which IFCX composition does not
 * read, so it belonged to no storey: missing from the tree, and left out of the default IFCX download without a word.
 * The same edges are read off those records here, before a recipient's model is built from the snapshot.
 */

import { composeIfcx, IFCLITE_ATTR, type IfcxFile } from '@ifc-lite/ifcx';
import { roomReferencePaths } from './entity-reference-wire.js';

/** The attributes naming the parent and its children, by upper-case class: the room spells a class as it was sent. */
const TREE_RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
  IFCRELCONTAINEDINSPATIALSTRUCTURE: ['RelatingStructure', 'RelatedElements'],
  IFCRELAGGREGATES: ['RelatingObject', 'RelatedObjects'],
};

type Edges = Record<string, string | null>;
interface Relation { path: string; parent: string; children: string[]; contains: boolean }
interface Tree {
  /** In the snapshot, and not deleted. */
  isThere: (path: string) => boolean;
  /** In the composed model as it stands, without the edges to be added. */
  isComposed: (path: string) => boolean;
  /** Whether the parent has an edge of this name, its own or an inherited one. */
  hasEdge: (parent: string, name: string) => boolean;
  holdsChildren: (path: string) => boolean;
  parentsOf: Map<string, string[]>;
}

/**
 * The tree as composition reads it. Merging the edges of each holder is all that takes, except where an edge was
 * removed or is inherited: what leaves the model with it is composition's to say, which costs seconds in a large room.
 */
function treeOf(snapshot: IfcxFile): Tree {
  const paths = new Set<string>(), deleted = new Set<string>();
  const edges = new Map<string, Edges>(), merged = new Set<string>();
  let compose = false;
  for (const { path, children, inherits, attributes } of snapshot.data) {
    paths.add(path);
    const gone = attributes?.[IFCLITE_ATTR.DELETED];
    if (gone === true) deleted.add(path);
    else if (gone !== undefined) deleted.delete(path);
    if (inherits) compose = true;
    if (!children) continue;
    // An entity that lost a child has further nodes, whose edges replace or remove (`null`) those before (#14465).
    const before = edges.get(path);
    if (!before) edges.set(path, children);
    else if (merged.has(path)) Object.assign(before, children);
    else { merged.add(path); edges.set(path, { ...before, ...children }); }
    if (!compose) for (const name in children) if (children[name] === null) { compose = true; break; }
  }
  const parentsOf = new Map<string, string[]>();
  const hold = (holder: string, child: string): void => {
    const parents = parentsOf.get(child);
    if (parents) parents.push(holder);
    else parentsOf.set(child, [holder]);
  };
  const isThere = (path: string) => paths.has(path) && !deleted.has(path);
  if (compose) {
    const composed = composeIfcx(snapshot);
    for (const [holder, { children }] of composed) for (const child of children.values()) hold(holder, child.path);
    return {
      isThere, isComposed: (path) => composed.has(path), parentsOf,
      hasEdge: (parent, name) => composed.get(parent)?.children.has(name) ?? false,
      holdsChildren: (path) => (composed.get(path)?.children.size ?? 0) > 0,
    };
  }
  for (const [holder, held] of edges) {
    if (deleted.has(holder)) continue;
    for (const name in held) if (held[name]) hold(holder, held[name]);
  }
  return {
    isThere, isComposed: isThere, parentsOf,
    hasEdge: (parent, name) => Boolean(edges.get(parent)?.[name]),
    holdsChildren: (path) => edges.has(path),
  };
}

/**
 * The name for a new edge: the child's path, as the seed writes it. Where the parent already has an edge of that name,
 * a counted one in the shape of a UUID, which is never read as the name of the element.
 */
function freeName(child: string, taken: (name: string) => boolean): string {
  let name = child;
  for (let i = 1; taken(name); i++) name = `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
  return name;
}

/** The containment and aggregation records of the snapshot, containment first. */
function treeRelations(snapshot: IfcxFile): Relation[] {
  const contained: Relation[] = [], aggregated: Relation[] = [];
  for (const { path, attributes } of snapshot.data) {
    const code = (attributes?.['bsi::ifc::class'] as { code?: unknown } | undefined)?.code;
    const type = typeof code === 'string' ? code.toUpperCase() : '', slots = TREE_RELATIONS[type];
    if (!slots) continue;
    const [parent] = roomReferencePaths(attributes?.[`bsi::ifc::prop::${slots[0]}`]);
    const children = roomReferencePaths(attributes?.[`bsi::ifc::prop::${slots[1]}`]);
    const contains = type !== 'IFCRELAGGREGATES';
    if (parent) (contains ? contained : aggregated).push({ path, parent, children, contains });
  }
  return [...contained, ...aggregated];
}

/**
 * Give each element that only a relationship record places its `children` edge.
 *
 * As the IFCX export reads them: containment decides over aggregation, and a parent that has a place over one that has
 * none, however long the chain of records that gives it one and in whatever order they come.
 */
export function addRelationChildren(snapshot: IfcxFile): IfcxFile {
  const listed = treeRelations(snapshot);
  if (listed.length === 0) return snapshot;
  const { isThere, isComposed, hasEdge, holdsChildren, parentsOf } = treeOf(snapshot);
  const relations = listed.filter(({ path, parent }) => isComposed(path) && isThere(parent));
  const byParent = new Map<string, Relation[]>(), contained = new Set<string>();
  for (const relation of relations) {
    const own = byParent.get(relation.parent);
    if (own) own.push(relation);
    else byParent.set(relation.parent, [relation]);
    if (relation.contains) for (const child of relation.children) if (child !== relation.parent) contained.add(child);
  }
  const added = new Map<string, Edges>();
  /** Whether `path` is `ancestor` or below it. The room's own edges can already hold a loop. */
  const isWithin = (path: string, ancestor: string): boolean => {
    const above = new Set([path]);
    for (const at of above) {
      if (at === ancestor) return true;
      for (const parent of parentsOf.get(at) ?? []) above.add(parent);
    }
    return false;
  };
  /** Place what these records name, and then what is below it. */
  const placeAll = (start: readonly Relation[]): void => {
    const pending = [...start];
    for (const { parent, children, contains } of pending) {
      if (!isComposed(parent) && !parentsOf.has(parent)) continue;
      for (const child of children) {
        // One the seed placed keeps its place. Only an element that holds others can be above its new parent.
        if (child === parent || !isThere(child) || parentsOf.has(child) || (!contains && contained.has(child))) continue;
        if ((holdsChildren(child) || added.has(child)) && isWithin(parent, child)) continue;
        parentsOf.set(child, [parent]);
        let list = added.get(parent);
        if (!list) added.set(parent, list = {});
        const names = list;
        list[freeName(child, (name) => hasEdge(parent, name) || Object.hasOwn(names, name))] = child;
        for (const below of byParent.get(child) ?? []) pending.push(below);
      }
    }
  };
  placeAll(relations.filter(({ parent }) => parentsOf.has(parent)));
  placeAll(relations.filter(({ contains }) => contains));
  // A containment that could not be used, since it would close a loop, no longer stands in the way of an aggregation.
  contained.clear();
  for (const relation of relations) if (!relation.contains) placeAll([relation]);
  if (added.size === 0) return snapshot;
  // Last, so that no earlier node of the parent takes an edge away again.
  return { ...snapshot, data: [...snapshot.data, ...[...added].map(([path, children]) => ({ path, children }))] };
}
