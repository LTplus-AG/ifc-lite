/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reading IFCX nodes, shared by the seeder and the overlay applier (`from-ifcx.ts`). */

import { IFCLITE_ATTR, type IfcxNode } from '@ifc-lite/ifcx';
import { readIfcClass } from './overlay-entity-attrs.js';
import { inflateStructuredAttributes } from './structured-attrs.js';

/** The nodes of each path together, in the order the file first names them. */
export function nodesByPath(data: readonly IfcxNode[]): Iterable<IfcxNode[]> {
  return groupNodesByPath(data).values();
}

/** The diff reader can prune tombstones in this same index. */
export function groupNodesByPath(data: readonly IfcxNode[]): Map<string, IfcxNode[]> {
  const groups = new Map<string, IfcxNode[]>();
  for (const node of data) {
    const group = groups.get(node.path);
    if (group) group.push(node);
    else groups.set(node.path, [node]);
  }
  return groups;
}

/**
 * One node for all a file says about a path: later values win, a `null` among
 * them included, as in composition. The children are those of the first node;
 * the seeder replays the others in order, so that the doc notes what they
 * remove (#14465).
 */
export function mergeNodes(first: IfcxNode, later: readonly IfcxNode[]): IfcxNode {
  const attributes = { ...first.attributes };
  const inherits = new Map(Object.entries(first.inherits ?? {}));
  for (const node of later) {
    Object.assign(attributes, node.attributes);
    for (const [role, target] of Object.entries(node.inherits ?? {})) {
      // The last template wins, so one that is set again after a `null` goes last.
      if (target === null) inherits.delete(role);
      else inherits.set(role, target);
    }
  }
  return { ...first, attributes, inherits: Object.fromEntries(inherits) };
}

/**
 * Whether the nodes of a path say only what a deleted entity had lost before,
 * as a snapshot does for one (`goneHolders`): no other data, and no edge left.
 */
export function onlyLostEdges(nodes: readonly IfcxNode[]): boolean {
  let deleted = false;
  const edges = new Map<string, unknown>();
  for (const { attributes, children, inherits } of nodes) {
    if (Object.keys(inherits ?? {}).length > 0) return false;
    for (const [key, value] of Object.entries(attributes ?? {})) {
      if (key !== IFCLITE_ATTR.DELETED) return false;
      deleted = value === true;
    }
    for (const [name, child] of Object.entries(children ?? {})) edges.set(name, child);
  }
  return deleted && edges.size > 0 && [...edges.values()].every(child => child === null);
}

export interface DecodedNode {
  path: string;
  ifcClass?: string;
  inflated: ReturnType<typeof inflateStructuredAttributes>;
  children: Record<string, string>;
  inherits: Record<string, string>;
  /** The node's `ifclite::deleted` opinion, if it carries one. */
  tombstone?: boolean;
  /** Roles/keys the node explicitly nulls out — IFCX removal opinions. */
  removedAttributes: string[];
  removedChildren: string[];
  removedInherits: string[];
}

interface RawIfcxNode {
  path?: string;
  attributes?: Record<string, unknown>;
  children?: Record<string, unknown>;
  inherits?: Record<string, unknown>;
}

/** The edges a node sets, and the names it removes. `fromEntries` keeps one that is called `__proto__`. */
function decodeEdges(edges: Record<string, unknown> | undefined): [set: Record<string, string>, removed: string[]] {
  const entries = Object.entries(edges ?? {});
  return [
    Object.fromEntries(entries.filter((edge): edge is [string, string] => typeof edge[1] === 'string')),
    entries.filter(([, target]) => target === null).map(([name]) => name),
  ];
}

/**
 * `stripTombstone` splits the two readers apart. The overlay applier
 * acts on `ifclite::deleted` and must not leave the marker behind as an
 * ordinary attribute (the same reason `bakeLayers` strips it from
 * survivors). `seedFromIfcx` has never interpreted it and must keep
 * storing it verbatim: it seeds live session docs in `apps/viewer` and
 * `snapshot/worker.ts`, and quietly dropping an attribute there would be
 * a behaviour change on a far more common path than this fix touches.
 */
export function decodeNode(node: IfcxNode, stripTombstone: boolean): DecodedNode | undefined {
  const rawNode = node as RawIfcxNode;
  const path = rawNode.path;
  if (!path) return undefined;

  // Null attribute values are removal opinions (minimal layers); with
  // nothing beneath them to remove, they mean "absent" — never store
  // them as values.
  const rawAttributes: Record<string, unknown> = {};
  const removedAttributes: string[] = [];
  let tombstone: boolean | undefined;
  for (const [key, value] of Object.entries(rawNode.attributes ?? {})) {
    if (key === IFCLITE_ATTR.DELETED) {
      if (typeof value === 'boolean') tombstone = value;
      if (stripTombstone) continue;
    }
    if (value === null) removedAttributes.push(key);
    else rawAttributes[key] = value;
  }
  // Re-inflate structured branches the snapshot writer folded into
  // namespaced attributes (#1031); the shape-gated remainder stays
  // in the flat attributes branch.
  const inflated = inflateStructuredAttributes(rawAttributes);

  const [children, removedChildren] = decodeEdges(rawNode.children);
  const [inherits, removedInherits] = decodeEdges(rawNode.inherits);

  return {
    path,
    ifcClass: readIfcClass(rawNode.attributes),
    inflated,
    children,
    inherits,
    tombstone,
    removedAttributes,
    removedChildren,
    removedInherits,
  };
}
