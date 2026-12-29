/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComposedNode } from './types.js';

export interface TraversalFrame {
  node: ComposedNode;
  parent: TraversalFrame | null;
  edgeName: string | null;
  depth: number;
}

export function findTraversalRoots(composed: Map<string, ComposedNode>): ComposedNode[] {
  const childPaths = new Set<string>();
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      childPaths.add(child.path);
    }
  }

  return [...composed.values()].filter((node) => !childPaths.has(node.path));
}

export function findTraversalSeeds(composed: Map<string, ComposedNode>): ComposedNode[] {
  const seeds: ComposedNode[] = [];
  const reachable = new Set<string>();
  const roots = findTraversalRoots(composed);

  for (const root of roots) {
    seeds.push(root);
    markReachable(root, reachable);
  }

  for (const node of composed.values()) {
    if (reachable.has(node.path)) continue;
    seeds.push(node);
    markReachable(node, reachable);
  }

  return seeds;
}

export function walkComposedFrames(
  composed: Map<string, ComposedNode>,
  visit: (frame: TraversalFrame) => void
): void {
  for (const seed of findTraversalSeeds(composed)) {
    traverse(seed, null, null, new Set([seed.path]), visit);
  }
}

export function getFrameLineage(frame: TraversalFrame): TraversalFrame[] {
  const lineage: TraversalFrame[] = [];
  let current: TraversalFrame | null = frame;
  while (current) {
    lineage.push(current);
    current = current.parent;
  }
  lineage.reverse();
  return lineage;
}

export function getNodeLineage(frame: TraversalFrame): ComposedNode[] {
  return getFrameLineage(frame).map((entry) => entry.node);
}

export function collectIncomingEdgeNames(composed: Map<string, ComposedNode>): Map<string, string[]> {
  const incomingNames = new Map<string, string[]>();
  const seenByPath = new Map<string, Set<string>>();

  for (const node of composed.values()) {
    for (const [edgeName, child] of node.children) {
      const names = incomingNames.get(child.path);
      if (!names) {
        incomingNames.set(child.path, [edgeName]);
        continue;
      }
      if (names.length === 1) {
        if (names[0] === edgeName) continue;
        names.push(edgeName);
        continue;
      }
      let seen = seenByPath.get(child.path);
      if (!seen) {
        seen = new Set(names);
        seenByPath.set(child.path, seen);
      }
      if (!seen.has(edgeName)) {
        seen.add(edgeName);
        names.push(edgeName);
      }
    }
  }

  return incomingNames;
}

/**
 * For each node, the edge names of every sibling under every parent that holds it (its own included). A
 * generator that must keep sibling edge names unique appends `_001` to the second `Window`; this is what lets
 * the name reader tell that suffix from a name that really ends in digits.
 */
export function collectSiblingEdgeNames(composed: Map<string, ComposedNode>): Map<string, ReadonlySet<string>> {
  // One shared set per parent, not a copy per child (O(k) rather than O(k²) for k children); a child held by
  // several parents gets the union, built only for that child.
  // A parent that holds one child under many edge names contributes its set once, not once per edge.
  const byChild = new Map<string, Set<ReadonlySet<string>>>();
  for (const node of composed.values()) {
    const names: ReadonlySet<string> = new Set(node.children.keys());
    for (const child of node.children.values()) {
      const sets = byChild.get(child.path);
      if (sets) sets.add(names);
      else byChild.set(child.path, new Set([names]));
    }
  }
  // Children held by the same parents share one union, so two parents with k shared children build it once.
  const ids = new Map<ReadonlySet<string>, number>();
  const unions = new Map<string, ReadonlySet<string>>();
  const siblings = new Map<string, ReadonlySet<string>>();
  for (const [path, sets] of byChild) {
    if (sets.size === 1) {
      siblings.set(path, sets.values().next().value as ReadonlySet<string>);
      continue;
    }
    const key = [...sets].map((set) => {
      let id = ids.get(set);
      if (id === undefined) ids.set(set, (id = ids.size));
      return id;
    }).sort((x, y) => x - y).join(',');
    let union = unions.get(key);
    if (!union) {
      const built = new Set<string>();
      for (const set of sets) for (const name of set) built.add(name);
      unions.set(key, (union = built));
    }
    siblings.set(path, union);
  }
  return siblings;
}

export function buildReachableAttributeIndex(
  composed: Map<string, ComposedNode>,
  attributeKey: string
): Map<string, boolean> {
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();

  const hasAttributeInReachableSubtree = (node: ComposedNode): boolean => {
    const cached = memo.get(node.path);
    if (cached !== undefined) return cached;
    if (visiting.has(node.path)) return false;

    visiting.add(node.path);
    let result = node.attributes.has(attributeKey);

    if (!result) {
      for (const child of node.children.values()) {
        if (hasAttributeInReachableSubtree(child)) {
          result = true;
          break;
        }
      }
    }

    visiting.delete(node.path);
    memo.set(node.path, result);
    return result;
  };

  for (const node of composed.values()) {
    hasAttributeInReachableSubtree(node);
  }

  return memo;
}

function markReachable(
  start: ComposedNode,
  reachable: Set<string>
): void {
  if (reachable.has(start.path)) return;
  reachable.add(start.path);
  if (start.children.size === 0) return;

  const stack: Array<Iterator<ComposedNode>> = [start.children.values()];
  while (stack.length > 0) {
    const iter = stack[stack.length - 1];
    if (!iter) break;
    const next = iter.next();
    if (next.done) {
      stack.pop();
      continue;
    }
    const child = next.value;
    if (reachable.has(child.path)) continue;
    reachable.add(child.path);
    if (child.children.size > 0) {
      stack.push(child.children.values());
    }
  }
}

function traverse(
  node: ComposedNode,
  parent: TraversalFrame | null,
  edgeName: string | null,
  path: Set<string>,
  visit: (frame: TraversalFrame) => void
): void {
  const frame: TraversalFrame = {
    node,
    parent,
    edgeName,
    depth: parent ? parent.depth + 1 : 0,
  };

  visit(frame);

  for (const [childEdgeName, child] of node.children) {
    const childPath = child.path;
    if (path.has(childPath)) continue;
    path.add(childPath);
    traverse(child, frame, childEdgeName, path, visit);
    path.delete(childPath);
  }
}
