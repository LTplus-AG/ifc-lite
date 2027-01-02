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
    traverse(seed, visit);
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
  const result = new Map<string, boolean>();
  const parents = new Map<string, string[]>();
  const queue: string[] = [];

  const seenNodes = new Set<ComposedNode>();
  const discoverStack: ComposedNode[] = [];
  for (const node of composed.values()) {
    if (!seenNodes.has(node)) {
      seenNodes.add(node);
      discoverStack.push(node);
    }
  }

  while (discoverStack.length > 0) {
    const node = discoverStack.pop()!;
    if (!result.has(node.path)) {
      result.set(node.path, false);
    }
    if (node.attributes.has(attributeKey) && result.get(node.path) !== true) {
      result.set(node.path, true);
      queue.push(node.path);
    }
    for (const child of node.children.values()) {
      let incoming = parents.get(child.path);
      if (!incoming) {
        incoming = [];
        parents.set(child.path, incoming);
      }
      incoming.push(node.path);
      if (!seenNodes.has(child)) {
        seenNodes.add(child);
        discoverStack.push(child);
      }
    }
  }

  for (let head = 0; head < queue.length; head++) {
    const path = queue[head];
    const incoming = parents.get(path);
    if (!incoming) continue;
    for (const parentPath of incoming) {
      if (result.get(parentPath) !== true) {
        result.set(parentPath, true);
        queue.push(parentPath);
      }
    }
  }

  return result;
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

interface WalkStackEntry {
  frame: TraversalFrame;
  pathKey: string;
  iter: Iterator<[string, ComposedNode]>;
}

function traverse(
  seed: ComposedNode,
  visit: (frame: TraversalFrame) => void
): void {
  const seedPath = seed.path;
  const activePath = new Set<string>([seedPath]);
  const rootFrame: TraversalFrame = {
    node: seed,
    parent: null,
    edgeName: null,
    depth: 0,
  };
  visit(rootFrame);

  const stack: WalkStackEntry[] = [
    { frame: rootFrame, pathKey: seedPath, iter: seed.children.entries() },
  ];

  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    const next = top.iter.next();
    if (next.done) {
      activePath.delete(top.pathKey);
      stack.pop();
      continue;
    }
    const [childEdgeName, child] = next.value;
    const childPath = child.path;
    if (activePath.has(childPath)) continue;
    activePath.add(childPath);
    const childFrame: TraversalFrame = {
      node: child,
      parent: top.frame,
      edgeName: childEdgeName,
      depth: top.frame.depth + 1,
    };
    visit(childFrame);
    if (child.children.size > 0) {
      stack.push({ frame: childFrame, pathKey: childPath, iter: child.children.entries() });
    } else {
      activePath.delete(childPath);
    }
  }
}
