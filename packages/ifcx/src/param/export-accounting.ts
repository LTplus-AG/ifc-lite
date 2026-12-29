/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The account of an export: what a node of each role may hold without a report, and what of a node is left over. */

import { ATTR, IFCLITE_ATTR, type ComposedNode, type IfcxFile } from '../types.js';
import { ownKeys } from './carrier.js';
import { leftOutOf } from '../child-names.js';
import { isValueKey } from './export-values.js';
import { PARAM_BAKED, PARAM_DERIVED, PARAM_REF, paramRecord } from './inputs-hash.js';

export const IFC_ATTRIBUTES = 'ifcxparam::ifc';
export const TYPE_NAME = 'bsi::ifc::prop::TypeName';
export const ROW = 'ifcxparam::row';

/** What became of a node. `passed` is not written itself, but what stands below it is. */
export type NodeRole = 'project' | 'spatial' | 'element' | 'type' | 'geometry' | 'passed' | 'material' | 'document';

/** What the export writes of a node, by its role. Whoever reads a value, a catalog entry or a port reports what is left of it. */
const WRITTEN: Readonly<Record<NodeRole, readonly string[]>> = {
  project: [ATTR.CLASS],
  spatial: [ATTR.CLASS, ATTR.TRANSFORM],
  element: [ATTR.CLASS, ATTR.TRANSFORM, ATTR.MESH, IFC_ATTRIBUTES, PARAM_REF],
  type: [ATTR.CLASS, TYPE_NAME, IFC_ATTRIBUTES, PARAM_REF, ROW, 'ifcxparam::catalog', 'ifcxparam::classification'],
  geometry: [ATTR.TRANSFORM, ATTR.MESH],
  passed: [ATTR.CLASS, ATTR.TRANSFORM],
  material: [ATTR.MATERIAL],
  document: [],
};

/**
 * What the export mapping leaves out of every node without a report, since it says how the file was made and nothing
 * about the building: documents, the bake settings and stamps, the formulas of `bind`, and the layer bookkeeping.
 */
const UNREPORTED = new Set<string>([
  ATTR.VISIBILITY, 'ifcxparam::definition', 'ifcxparam::mesh', 'ifcxparam::bakeProfile', PARAM_BAKED, PARAM_DERIVED,
  IFCLITE_ATTR.DELETED, IFCLITE_ATTR.DERIVED, IFCLITE_ATTR.META,
]);

/** The roles that have values, and materials that the writer associates or reports. */
const PRODUCTS: readonly NodeRole[] = ['element', 'type'];

/** Members of `ifcxparam::ifc` that no reader of it knows. */
function unknownMembers(node: ComposedNode): string[] {
  if (!node.attributes.has(IFC_ATTRIBUTES)) return [];
  const stated = paramRecord(node.attributes.get(IFC_ATTRIBUTES));
  if (!stated) return [IFC_ATTRIBUTES];
  return Object.entries(stated).filter(([member, value]) => !['type', 'occurrence'].includes(member) || !paramRecord(value))
    .map(([member]) => `${IFC_ATTRIBUTES} ${member}`);
}

/**
 * What a node holds that has no place in the output.
 *
 * @param sources the type and the material of the node: what it has from them is accounted for there.
 * @param taken keys of a type node that its occurrences show in its place.
 */
export function unwrittenContent(
  node: ComposedNode, role: NodeRole, sources: readonly (ComposedNode | undefined)[], taken?: ReadonlySet<string>,
): string[] {
  const own = ownKeys(node);
  const inherited = (key: string): boolean => !own.has(key) && sources.some(source => source?.attributes.has(key));
  const shown = (key: string): boolean => (!!taken?.has(key) && WRITTEN.element.includes(key)) || (PRODUCTS.includes(role) && isValueKey(key));
  const content = [...node.attributes.keys()].filter(key => !WRITTEN[role].includes(key) && !UNREPORTED.has(key)
    && !key.startsWith('ifcxparam::bind::') && !inherited(key) && !shown(key));
  if (WRITTEN[role].includes(IFC_ATTRIBUTES) && !inherited(IFC_ATTRIBUTES)) content.push(...unknownMembers(node));
  // The edges of an element are reported where its type is looked up.
  for (const edge of Object.keys(node.inherits ?? {})) {
    if (edge === 'material' && (PRODUCTS.includes(role) || role === 'geometry')) continue;
    if (edge === 'material') content.push(edge);
    else if (role !== 'element') content.push(`the edge ${edge}`);
  }
  // The walk goes on below the other nodes.
  const isEnd = role === 'document' || role === 'material' || role === 'type' || node.attributes.has(PARAM_BAKED);
  if (isEnd) content.push(...[...node.children.keys()].map(name => `the child ${name}`));
  const hasPorts = Object.keys(paramRecord(paramRecord(node.attributes.get(PARAM_DERIVED))?.ports) ?? {}).length > 0;
  if (hasPorts && role !== 'element' && !inherited(PARAM_DERIVED)) content.push('ports');
  return content.sort();
}

/** What a message calls a layer: its place, the weakest first, and its id. */
function layerName({ header }: IfcxFile, i: number): string {
  const id = paramRecord(header)?.id;
  return `layer ${i + 1}${typeof id === 'string' && id ? ` (${id})` : ''}`;
}

/** The layers that hold each node, for a message on one of them. Empty for a single layer, which needs no name. */
export function layersOfNodes(layers: readonly IfcxFile[]): ReadonlyMap<string, readonly string[]> {
  const holders = new Map<string, string[]>();
  if (layers.length < 2) return holders;
  layers.forEach((layer, i) => {
    const name = layerName(layer, i);
    for (const path of new Set(layer.data.map(node => node.path))) {
      const names = holders.get(path);
      if (names) names.push(name);
      else holders.set(path, [name]);
    }
  });
  return holders;
}

/** Nodes named by a path of child names, such as `wall/Window`, which several layers are composed without. */
export function ignoredNodes(layers: readonly IfcxFile[], composed: ReadonlyMap<string, ComposedNode>): { path: string; layer: string }[] {
  const leftOut = leftOutOf(composed);
  return layers.flatMap((file, i) => {
    const paths = new Set(file.data.map(({ path }) => path).filter(path => leftOut.has(path)));
    return [...paths].map(path => ({ path, layer: layerName(file, i) }));
  });
}

/** Edges to nodes that no layer holds, as the path of the node and the edge. A deleted node is no loss. */
export function danglingEdges(
  layers: readonly IfcxFile[], composed: ReadonlyMap<string, ComposedNode>, known: Pick<ReadonlyMap<string, unknown>, 'has'>,
): { path: string; edge: string; target: string }[] {
  const children = new Map<string, Map<string, string | null>>();
  for (const { data } of layers) {
    for (const { path, children: named } of data) {
      const edges = children.get(path) ?? new Map<string, string | null>();
      // A stronger layer replaces or removes the edge of a weaker one.
      for (const [edge, target] of Object.entries(named ?? {})) edges.set(edge, target);
      children.set(path, edges);
    }
  }
  return [...composed.values()].filter(({ path }) => known.has(path)).flatMap(node => {
    const { path } = node;
    const lost = [...children.get(path) ?? []].filter(([edge, target]) => {
      const child = node.children.get(edge);
      return target !== null && !(child ? known.has(child.path) : known.has(target));
    });
    const missing = Object.entries(node.inherits ?? {}).filter(([, target]) => !known.has(target));
    return [...lost, ...missing].map(([edge, target]) => ({ path, edge, target: String(target) }));
  });
}
