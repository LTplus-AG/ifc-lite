/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX Composition Engine
 * Flattens ECS-style nodes into a composed tree structure
 */

import { IFCLITE_ATTR, type IfcxFile, type IfcxNode, type ComposedNode } from './types.js';
import { applyTombstones } from './tombstones.js';
import { dropRemovedChildren, mergeChildren, mergeInherits, noLostEdges, noteLostAliases, type LostEdges } from './removed-children.js';
import { rememberOwn, transferOwn, missingReferences } from './param/carrier.js';
import { resolveNodePaths, warnMissingReferences } from './composition-paths.js';
import { inheritsField } from './definitions.js';

interface PreComposedNode {
  path: string;
  children: Record<string, string | null>;
  removedChildren?: Set<string>;
  removedAttributes?: Set<string>;
  inherits: Record<string, string | null>;
  attributes: Record<string, unknown>;
}

/**
 * Compose IFCX nodes into a flattened tree structure.
 *
 * Algorithm:
 * 1. Group all nodes by path (multiple nodes can reference same path)
 * 2. Merge attributes (later wins - layer semantics)
 * 3. Resolve inherits references (type-level data)
 * 4. Build parent-child tree from children references
 * 5. Apply tombstones: nodes whose strongest `ifclite::deleted` opinion is
 *    true are removed together with their subtrees (see tombstones.ts)
 * 6. Drop children whose every lost edge was removed with `null` (see removed-children.ts)
 */
export function composeIfcx(file: IfcxFile): Map<string, ComposedNode> {
  return composeNodes(file.data);
}

// A writer must not make decisions from the stubs that a tolerant read returns at a cycle.
type DepthLimit = { maxDepth: number; heights: Map<string, number> };

export function composeNodes(data: readonly IfcxNode[], maxDepth?: number): Map<string, ComposedNode> {
  // Phase 1: Group nodes by path
  const nodesByPath = new Map<string, IfcxNode[]>();
  for (const node of data) {
    let existing = nodesByPath.get(node.path);
    if (!existing) {
      existing = [];
      nodesByPath.set(node.path, existing);
    }
    existing.push(node);
  }

  // Phase 2: Flatten to pre-composition nodes
  const preComposed = new Map<string, PreComposedNode>();
  const lostEdges = noLostEdges();
  for (const [path, nodes] of nodesByPath) {
    const pre = flattenNodes(path, nodes, lostEdges);
    rememberOwn(pre, pre);
    preComposed.set(path, pre);
  }

  noteLostAliases(preComposed, lostEdges);
  resolveNodePaths(preComposed);

  // Phase 3: Resolve inherits and build tree
  const composed = new Map<string, ComposedNode>();
  const visited = new Set<string>();
  const limit = maxDepth === undefined ? undefined : { maxDepth, heights: new Map<string, number>() };
  for (const path of preComposed.keys()) {
    if (!composed.has(path)) {
      composeNode(path, preComposed, composed, visited, limit);
    }
  }

  // Phase 4: Apply deletion overlays, then removed child edges
  applyTombstones(composed);
  dropRemovedChildren(composed, lostEdges);
  warnMissingReferences(preComposed, composed);
  return composed;
}

/**
 * Flatten multiple nodes with the same path into a single pre-composed node.
 * Later nodes override earlier ones (layer semantics).
 */
function flattenNodes(path: string, nodes: IfcxNode[], lostEdges: LostEdges): PreComposedNode {
  const result: PreComposedNode = {
    path,
    children: Object.create(null), // `__proto__` is a name like any other
    inherits: {},
    attributes: {},
  };

  // Later nodes override earlier (layer semantics)
  for (const node of nodes) {
    if (node.children) {
      // Later wins, INCLUDING null: a null is a removal opinion and must
      // survive flattening as a mask — composeNode resolves it after
      // inheritance so a removed child also shadows an inherited child of
      // the same name, mirroring the attribute mask (#1031). A later
      // non-null opinion overwrites the mask (resurrect).
      mergeChildren(result, node.children, lostEdges);
    }
    if (node.inherits) {
      mergeInherits(result, node.inherits, lostEdges);
    }
    if (node.attributes) {
      // Later wins, INCLUDING null: a null is a removal opinion and must
      // survive flattening as a mask — composeNode resolves it after
      // inheritance so removals also shadow inherited values (#1031). A
      // later non-null opinion overwrites the mask (resurrect).
      Object.assign(result.attributes, node.attributes);
    }
  }

  return result;
}

/**
 * Compose a single node by resolving its inherits and children.
 */
function composeNode(
  path: string,
  preComposed: Map<string, PreComposedNode>,
  composed: Map<string, ComposedNode>,
  visited: Set<string>,
  limit?: DepthLimit,
): ComposedNode {
  // Count the entire suffix on a cache hit, even when the file lists a child
  // before its parents. A missing reference contributes one leaf.
  if (limit && (visited.has(path) || visited.size + (limit.heights.get(path) ?? 1) > limit.maxDepth)) {
    throw new RangeError(`Cannot edit a cyclic or deeply nested scene at ${path}`);
  }
  // Already composed?
  const existing = composed.get(path);
  if (existing) {
    return existing;
  }

  // Cycle detection: break the cycle gracefully instead of aborting the parse.
  // (Mirrors federated-composition.ts and traversal.ts, which both tolerate cycles.)
  if (visited.has(path)) {
    const stub: ComposedNode = { path, attributes: new Map(), children: new Map() };
    composed.set(path, stub);
    console.warn(`[ifcx] Circular reference detected, breaking cycle at: ${path}`);
    return stub;
  }
  visited.add(path);

  try {
    const pre = preComposed.get(path);
    const node: ComposedNode = {
      path,
      attributes: new Map(),
      children: new Map(),
    };

    if (!pre) {
      missingReferences.add(node);
      composed.set(path, node);
      return node;
    }

    let height = 1;
    const links = inheritsField(pre.inherits);
    for (const inheritPath of Object.values(links.inherits ?? {})) {
      if (inheritPath) {
        const inherited = composeNode(inheritPath, preComposed, composed, visited, limit);
        if (limit) height = Math.max(height, 1 + (limit.heights.get(inheritPath) ?? 1));
        // Composed maps omit removals. Carry them across templates so a later
        // inherit can mask an earlier value and a stronger value can restore it.
        // A deletion is about the template's own path and is never inherited (#15570).
        const parent = preComposed.get(inheritPath);
        if (parent?.removedAttributes) {
          for (const key of parent.removedAttributes) {
            if (key === IFCLITE_ATTR.DELETED) continue;
            node.attributes.delete(key);
            (pre.removedAttributes ??= new Set()).add(key);
          }
        }
        for (const [key, value] of inherited.attributes) {
          if (key === IFCLITE_ATTR.DELETED) continue;
          pre.removedAttributes?.delete(key);
          node.attributes.set(key, value);
        }
        const removed = parent?.removedChildren;
        if (removed) {
          for (const key of removed) {
            node.children.delete(key);
            (pre.removedChildren ??= new Set()).add(key);
          }
        }
        for (const [key, child] of inherited.children) {
          pre.removedChildren?.delete(key);
          node.children.set(key, child);
        }
      }
    }

    // Apply own attributes (override inherited). Null opinions are removal
    // masks: they delete the (possibly inherited) attribute and never
    // appear in composed output.
    for (const [key, value] of Object.entries(pre.attributes)) {
      if (value === null) {
        (pre.removedAttributes ??= new Set()).add(key);
        node.attributes.delete(key);
      } else {
        pre.removedAttributes?.delete(key);
        node.attributes.set(key, value);
      }
    }

    // Resolve children. A null opinion is a removal mask: it deletes the
    // (possibly inherited) child and never appears in composed output.
    for (const [name, childPath] of Object.entries(pre.children)) {
      if (childPath === null || (typeof childPath === 'string' && childPath.includes('/') && !preComposed.has(childPath))) {
        (pre.removedChildren ??= new Set()).add(name);
        node.children.delete(name);
      } else if (childPath) {
        pre.removedChildren?.delete(name);
        const child = composeNode(childPath, preComposed, composed, visited, limit);
        if (limit) height = Math.max(height, 1 + (limit.heights.get(childPath) ?? 1));
        node.children.set(name, child);
      }
    }

    // A tombstone on a template later strips its placeholder children from
    // every occurrence. Remember only links that survived the local overrides
    // so the warning can still name the occurrence that lost them.
    if (links.inherits) {
      for (const [name, child] of node.children) {
        if (missingReferences.has(child)) pre.children[name] = child.path;
      }
    }
    transferOwn(pre, node, pre.removedAttributes);
    Object.assign(node, links);

    limit?.heights.set(path, height);
    composed.set(path, node);
    return node;
  } finally {
    visited.delete(path);
  }
}

/**
 * Find root nodes (nodes with no parent reference). A removed child is not
 * one of them: composition has already dropped it (#14459).
 */
export function findRoots(composed: Map<string, ComposedNode>): ComposedNode[] {
  const roots: ComposedNode[] = [];
  const childPaths = new Set<string>();

  // Collect all child paths
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      childPaths.add(child.path);
    }
  }

  // Roots are nodes not referenced as children
  for (const node of composed.values()) {
    if (!childPaths.has(node.path)) {
      roots.push(node);
    }
  }

  return roots;
}

/**
 * Get all descendant nodes of a given node — the whole subtree, not just
 * the direct children. Each node appears once; a cycle terminates.
 *
 * The child is marked visited by the recursive call that opens on it, NOT
 * by the loop before it. Marking it here and then recursing made
 * `traverse`'s own `visited.has(n.path)` guard fire on entry every single
 * time, so the walk returned after one level: `a -> b -> c -> d` answered
 * `[b]` instead of `[b, c, d]`. The two tests over this function could not
 * see it — one asserts only that the result is duplicate-free (true of a
 * one-level result) and the other's expectation, `['b']` for a two-node
 * cycle, is what the truncated walk produces anyway.
 */
export function getDescendants(node: ComposedNode): ComposedNode[] {
  const descendants: ComposedNode[] = [];
  const visited = new Set<string>();

  function traverse(n: ComposedNode): void {
    if (visited.has(n.path)) return;
    visited.add(n.path);

    for (const child of n.children.values()) {
      if (visited.has(child.path)) continue;
      descendants.push(child);
      traverse(child);
    }
  }

  traverse(node);
  return descendants;
}
