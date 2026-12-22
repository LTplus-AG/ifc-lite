/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, IFCLITE_ATTR, type ComposedNode, type IfcxFile } from '../types.js';
import { ownKeys } from './carrier.js';
import { PARAM_BAKED, PARAM_DERIVED, paramRecord } from './inputs-hash.js';

/**
 * What the export writes, reports under a name of its own, or leaves out because it says how the file was made and
 * nothing about the building: the bake settings, the stamps, the formulas of `bind` and the layer bookkeeping.
 */
const ACCOUNTED = new Set<string>([
  ATTR.CLASS, ATTR.TRANSFORM, ATTR.MESH, ATTR.VISIBILITY, ATTR.DIFFUSE_COLOR, ATTR.OPACITY, 'bsi::ifc::prop::TypeName',
  ...['row', 'ifc', 'derived', 'baked', 'bakeProfile', 'stale', 'definition', 'mesh'].map(key => `ifcxparam::${key}`),
  'ifclite::georeference::v1', IFCLITE_ATTR.DELETED, IFCLITE_ATTR.DERIVED, IFCLITE_ATTR.META,
]);

/**
 * What a node holds that has no place in the output: its own attributes, as inherited ones are those of the type, its
 * material and its ports.
 */
export function unwrittenContent(node: ComposedNode): string[] {
  const own = ownKeys(node);
  const keys = [...node.attributes.keys()].filter(key => own.has(key) && !ACCOUNTED.has(key) && !key.startsWith('ifcxparam::bind::'));
  const bakes = [...node.children.values()].filter(child => child.attributes.has(PARAM_BAKED));
  if ([node, ...bakes].some(({ inherits }) => inherits?.material)) keys.push('material');
  if (Object.keys(paramRecord(paramRecord(node.attributes.get(PARAM_DERIVED))?.ports) ?? {}).length) keys.push('ports');
  return keys.sort();
}

/** Children and materials that a node names and no layer holds, as the path of the node and the edge. */
export function danglingEdges(layers: readonly IfcxFile[]): { path: string; edge: string; target: string }[] {
  const known = new Set(layers.flatMap(({ data }) => data.map(({ path }) => path)));
  const edges = new Map<string, { path: string; edge: string; target: string | null }>();
  for (const { data } of layers) {
    for (const { path, children, inherits } of data) {
      const named = [...Object.entries(children ?? {}), ...Object.entries(inherits ?? {}).filter(([edge]) => edge === 'material')];
      // A stronger layer replaces or removes the edge of a weaker one.
      for (const [edge, target] of named) edges.set(JSON.stringify([path, edge]), { path, edge, target });
    }
  }
  return [...edges.values()].flatMap(({ path, edge, target }) => (target === null || known.has(target) ? [] : [{ path, edge, target }]));
}
