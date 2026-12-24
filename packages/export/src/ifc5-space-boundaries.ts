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
  const isBelow = (id: number, space: number): boolean =>
    [...TREE_RELATIONS].some((type) => dataStore.relationships?.getRelated(id, type, 'inverse').includes(space));
  for (const [space, elements] of dataStore.spatialHierarchy?.bySpace ?? []) {
    const holder = written.get(space);
    if (!holder) continue;
    for (const element of elements) {
      const target = written.get(element);
      if (!target || isBelow(element, space)) continue; // what is in the space is its child
      const path = maps.newPath();
      const children = holder.children ??= Object.create(null) as Record<string, string | null>;
      children[`Boundary_${path}`] = path;
      nodes.push({ path, attributes: { 'bsi::ifc::spaceBoundary': { relatedelement: { ref: target.path }, relatingspace: { ref: holder.path } } } });
    }
  }
  return nodes;
}
