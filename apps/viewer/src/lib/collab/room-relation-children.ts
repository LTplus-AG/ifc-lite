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

import { IFCLITE_ATTR, type IfcxFile } from '@ifc-lite/ifcx';
import { roomReferencePaths } from './entity-reference-wire.js';

/** The attributes naming the parent and its children, by upper-case class: the room spells a class as it was sent. */
const TREE_RELATIONS: Readonly<Record<string, readonly [parent: string, children: string]>> = {
  IFCRELCONTAINEDINSPATIALSTRUCTURE: ['RelatingStructure', 'RelatedElements'],
  IFCRELAGGREGATES: ['RelatingObject', 'RelatedObjects'],
};

type Edges = Record<string, string | null>;

/** The snapshot as composition reads it: which paths are there, and the edges each holder is left with. */
function placedElements(snapshot: IfcxFile) {
  const paths = new Set<string>(), deleted = new Set<string>();
  const edges = new Map<string, Edges>(), merged = new Set<string>();
  for (const { path, children, attributes } of snapshot.data) {
    paths.add(path);
    const gone = attributes?.[IFCLITE_ATTR.DELETED];
    if (gone === true) deleted.add(path);
    else if (gone !== undefined) deleted.delete(path);
    if (!children) continue;
    // An entity that lost a child has further nodes, whose edges replace or remove (`null`) those before (#14465).
    const before = edges.get(path);
    if (!before) edges.set(path, children);
    else if (merged.has(path)) Object.assign(before, children);
    else { merged.add(path); edges.set(path, { ...before, ...children }); }
  }
  const parentsOf = new Map<string, string[]>();
  for (const [holder, held] of edges) {
    if (deleted.has(holder)) continue;
    for (const name in held) {
      const child = held[name];
      if (!child) continue;
      const parents = parentsOf.get(child);
      if (parents) parents.push(holder);
      else parentsOf.set(child, [holder]);
    }
  }
  return { isThere: (path: string) => paths.has(path) && !deleted.has(path), edges, parentsOf };
}

/** Give each element that only a relationship record places its `children` edge. */
export function addRelationChildren(snapshot: IfcxFile): IfcxFile {
  const relations: Array<{ parent: string; children: string[] }> = [];
  for (const node of snapshot.data) {
    const code = (node.attributes?.['bsi::ifc::class'] as { code?: unknown } | undefined)?.code;
    const slots = typeof code === 'string' ? TREE_RELATIONS[code.toUpperCase()] : undefined;
    if (!slots) continue;
    const [parent] = roomReferencePaths(node.attributes?.[`bsi::ifc::prop::${slots[0]}`]);
    if (parent) relations.push({ parent, children: roomReferencePaths(node.attributes?.[`bsi::ifc::prop::${slots[1]}`]) });
  }
  if (relations.length === 0) return snapshot;
  const { isThere, edges, parentsOf } = placedElements(snapshot);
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
  for (const { parent, children } of relations) {
    if (!isThere(parent)) continue;
    for (const child of children) {
      // One the seed placed keeps its place. Only an element that holds others can be above its new parent.
      if (child === parent || !isThere(child) || parentsOf.has(child)) continue;
      if ((edges.has(child) || added.has(child)) && isWithin(parent, child)) continue;
      parentsOf.set(child, [parent]);
      let list = added.get(parent);
      if (!list) added.set(parent, list = {});
      list[child] = child;
    }
  }
  if (added.size === 0) return snapshot;
  // Last, so that no earlier node of the parent takes an edge away again.
  return { ...snapshot, data: [...snapshot.data, ...[...added].map(([path, children]) => ({ path, children }))] };
}
