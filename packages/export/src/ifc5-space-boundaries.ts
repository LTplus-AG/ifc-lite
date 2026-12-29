/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The elements that bound a space in an IFCX file (#14869). A wall there hangs in its storey, and a node below the space
 * names it in `bsi::ifc::spaceBoundary`. The export writes such nodes, so that the wall keeps its place and the space its walls.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { Ifc5EntityMaps } from './ifc5-entity-maps.js';
import { TREE_RELATIONS } from './ifc5-tree-scope.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

/** Adds the boundaries between written elements to the nodes of their spaces, and returns the nodes that state them. */
export function writeSpaceBoundaries(
  dataStore: IfcDataStore, maps: Ifc5EntityMaps, written: ReadonlyMap<number, IfcxNodeOutput>,
): IfcxNodeOutput[] {
  const nodes: IfcxNodeOutput[] = [];
  if (dataStore.schemaVersion !== 'IFC5') return nodes;
  /** Everything below `space`, at any depth. */
  const below = (space: number, childrenOf: (id: number) => readonly number[]): Set<number> => {
    const found = new Set<number>();
    for (const open = [space]; open.length;) {
      for (const child of childrenOf(open.pop()!)) if (!found.has(child)) { found.add(child); open.push(child); }
    }
    return found;
  };
  const inSource = (id: number): number[] => [...TREE_RELATIONS].flatMap((type) => dataStore.relationships?.getRelated(id, type, 'forward') ?? []);
  // @raw-entity-enumeration-ok what bounds a space is stated in the source only; the edited tree decides below what is inside it
  for (const [space, elements] of dataStore.spatialHierarchy?.bySpace ?? []) {
    const holder = written.get(space);
    if (!holder) continue;
    // What is in the space now is its child. What was in it in the file is content that moved out, no boundary.
    const inside = below(space, (id) => maps.childrenOf.get(id) ?? []);
    const wasInside = below(space, inSource);
    for (const element of elements) {
      const target = written.get(element);
      if (!target || inside.has(element) || wasInside.has(element)) continue;
      const path = maps.newPath();
      const children = holder.children ??= Object.create(null) as Record<string, string | null>;
      children[`Boundary_${path}`] = path;
      nodes.push({ path, attributes: { 'bsi::ifc::spaceBoundary': { relatedelement: { ref: target.path }, relatingspace: { ref: holder.path } } } });
    }
  }
  return nodes;
}
