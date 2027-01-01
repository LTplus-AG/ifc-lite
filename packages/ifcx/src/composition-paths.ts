// SPDX-License-Identifier: MPL-2.0
import { nameStarts, slashNodes } from './child-names.js';

/** What a node holds and inherits, by edge name; `null` removes an edge. */
export interface ChildSource {
  children: Record<string, string | null>;
  inherits: Record<string, string | null>;
}

interface Alias {
  path: string;
  edge: string;
  target: string;
}

function aliases(nodes: ReadonlyMap<string, ChildSource>, field: 'inherits' | 'children') {
  const refs: Alias[] = [];
  for (const [path, node] of nodes) {
    for (const [edge, target] of Object.entries(node[field])) {
      if (typeof target === 'string' && target.includes('/') && !nodes.has(target)) refs.push({ path, edge, target });
    }
  }
  return refs;
}

// Resolve the original targets against one snapshot before changing any edge.
// A cyclic result is reusable only at the root, never inside another walk.
function updateLinks(nodes: ReadonlyMap<string, ChildSource>, field: 'inherits' | 'children', refs: Alias[], depth: number) {
  const cache = new Map<string, string | null>();
  const roots = new Map<string, string | null>();
  const slashed = slashNodes(refs.length ? nodes.keys() : []);
  for (const { target } of refs) {
    if (!cache.has(target) && !roots.has(target)) roots.set(target, compositionTarget(nodes, slashed, target, cache, depth));
  }
  let changed = false;
  for (const { path, edge, target } of refs) {
    const links = nodes.get(path)![field];
    const id = (cache.has(target) ? cache.get(target) : roots.get(target)) ?? target;
    if (links[edge] !== id) {
      links[edge] = id;
      changed = true;
    }
  }
  return changed;
}

export function resolveChildPaths(nodes: ReadonlyMap<string, ChildSource>, depth: number) {
  updateLinks(nodes, 'children', aliases(nodes, 'children'), depth);
}

// Standalone composition can follow resolved templates directly. Federation
// materializes the depth-limited children before each check, so it must
// inspect those fields without walking the templates a second time.
interface Federation<T> {
  maxDepth: number;
  compose: () => T;
  restore: () => void;
}

export function reconcileInheritance(nodes: ReadonlyMap<string, ChildSource>): void;
export function reconcileInheritance<T>(nodes: ReadonlyMap<string, ChildSource>, federation: Federation<T>): T;
export function reconcileInheritance<T>(nodes: ReadonlyMap<string, ChildSource>, federation?: Federation<T>) {
  const refs = aliases(nodes, 'inherits');
  if (!refs.length) return federation?.compose();
  updateLinks(nodes, 'inherits', refs, federation ? federation.maxDepth + 1 : Infinity);
  for (let pass = 0; pass < 16; pass++) {
    const result = federation?.compose();
    if (!updateLinks(nodes, 'inherits', refs, federation ? 0 : Infinity)) return result;
    if (pass < 15) federation?.restore();
  }
  throw new RangeError('IFCX inheritance alias reconciliation limit exceeded');
}

/**
 * Replace every edge that names its target by a path (`project/level`) with the node that path leads to, in place, as
 * composition does before it reads the tree. A path that leads nowhere stays as it is.
 */
export function resolveNodePaths(nodes: ReadonlyMap<string, ChildSource>): void {
  reconcileInheritance(nodes);
  resolveChildPaths(nodes, Infinity);
}

function compositionTarget(
  nodes: ReadonlyMap<string, ChildSource>, slashed: ReturnType<typeof slashNodes>, target: string, cache: Map<string, string | null>, maxDepth: number,
) {
  // Cache successful inherited steps within this target. An authored path
  // can repeat the same step arbitrarily often without expanding it again.
  const steps = new Map<string, Map<string, string>>();
  let remaining = 65_536;
  function charge() {
    if (--remaining < 0) throw new RangeError('IFCX path resolution work limit exceeded');
  }

  // Yield nested aliases to the explicit stack below. A failed template
  // candidate leaves weaker siblings eligible, but a local mask is final.
  function* resolve(path: string): Generator<string, string | null, string | null> {
    for (const { root, segments } of nameStarts(path, slashed)) {
      const found = segments.length ? yield* follow(root, segments) : null;
      if (found) return found;
    }
    return null;
  }

  function* follow(root: string, segments: string[]): Generator<string, string | null, string | null> {
    let parent = root;
    for (const name of segments) {
      const cached = steps.get(parent)?.get(name);
      if (cached !== undefined) {
        parent = cached;
        continue;
      }
      const seen = new Map<string, number>();
      const candidates = [{ ref: parent, depth: 0 }];
      let next: string | null = null;
      while (candidates.length) {
        // The first lookup is bounded by the authored segment count.
        // Additional candidates were charged when their edges were read.
        const candidate = candidates.pop()!;
        const current = yield candidate.ref;
        if (!current || (seen.get(current) ?? Infinity) <= candidate.depth) continue;
        seen.set(current, candidate.depth);
        const source = nodes.get(current);
        if (!source) continue;
        if (Object.hasOwn(source.children, name)) {
          const child = source.children[name];
          if (typeof child === 'string') next = yield child;
          break;
        }
        if (candidate.depth >= maxDepth) continue;
        for (const ref of Object.values(source.inherits)) {
          charge();
          if (typeof ref === 'string') candidates.push({ ref, depth: candidate.depth + 1 });
        }
      }
      if (!next) return null;
      if (!cyclic && seen.size > 1) {
        let children = steps.get(parent);
        if (!children) steps.set(parent, children = new Map());
        children.set(name, next);
      }
      parent = next;
    }
    return parent;
  }

  const active = new Set([target]);
  const frames = [{ path: target, walk: resolve(target) }];
  let result: string | null = null;
  let cyclic = false;
  while (frames.length) {
    const frame = frames[frames.length - 1];
    const step = frame.walk.next(result);
    if (step.done) {
      result = step.value;
      active.delete(frame.path);
      frames.pop();
      // A back edge can make the result depend on the active ancestors.
      if (!cyclic) cache.set(frame.path, result);
      continue;
    }
    const ref = step.value;
    if (nodes.has(ref) || !ref.includes('/')) result = ref;
    else if (active.has(ref)) {
      cyclic = true;
      result = null;
    } else if (cache.has(ref)) result = cache.get(ref)!;
    else {
      charge();
      active.add(ref);
      frames.push({ path: ref, walk: resolve(ref) });
    }
  }
  return result;
}

function activeInherits(node: ChildSource): string[] {
  const parents: string[] = [];
  for (const name in node.inherits) {
    if (!Object.hasOwn(node.inherits, name)) continue;
    const target = node.inherits[name];
    if (target) parents.push(target);
  }
  return parents;
}

/** Effective target of child edge `name` on `path`: own opinion wins, then last-listed inherit. */
function effectiveChild(
  nodes: ReadonlyMap<string, ChildSource>,
  path: string,
  name: string,
  seen = new Set<string>(),
): string | null | undefined {
  if (seen.has(path)) return undefined;
  seen.add(path);
  const node = nodes.get(path);
  if (!node) return undefined;
  if (Object.hasOwn(node.children, name)) return node.children[name];
  const parents = activeInherits(node);
  for (let i = parents.length - 1; i >= 0; i--) {
    const found = effectiveChild(nodes, parents[i], name, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Count or find the first effective missing child on `path` without retaining per-occurrence copies. */
function walkMissingChildren(
  nodes: ReadonlyMap<string, ChildSource>,
  path: string,
  stopAtFirst: boolean,
): { count: number; example: string } {
  const seenNames = new Set<string>();
  const seenNodes = new Set<string>();
  let count = 0;
  let example = '';
  const visit = (at: string): boolean => {
    if (seenNodes.has(at)) return false;
    seenNodes.add(at);
    const node = nodes.get(at);
    if (!node) return false;
    for (const name in node.children) {
      if (!Object.hasOwn(node.children, name) || seenNames.has(name)) continue;
      seenNames.add(name);
      const target = node.children[name];
      if (target !== null && !nodes.has(target)) {
        if (count++ === 0) example = `“${path}” refers to “${target}” through “${name}”`;
        if (stopAtFirst) return true;
      }
    }
    const parents = activeInherits(node);
    for (let i = parents.length - 1; i >= 0; i--) {
      if (visit(parents[i])) return true;
    }
    return false;
  };
  visit(path);
  return { count, example };
}

function countOwnMissingReferences(
  nodes: ReadonlyMap<string, ChildSource>,
  composed: ReadonlyMap<string, unknown>,
  field: 'children' | 'inherits',
): { missing: number; example: string } {
  let missing = 0;
  let example = '';
  for (const [path, node] of nodes) {
    if (!composed.has(path)) continue;
    const links = node[field];
    for (const name in links) {
      if (!Object.hasOwn(links, name)) continue;
      const target = links[name];
      if (target === null || nodes.has(target)) continue;
      if (missing++ === 0) example = `“${path}” refers to “${target}” through “${name}”`;
    }
  }
  return { missing, example };
}

function countInheritedMissingChildren(
  nodes: ReadonlyMap<string, ChildSource>,
  composed: ReadonlyMap<string, unknown>,
): { missing: number; example: string } {
  // Memoize one integer per inherited template so N occurrences of a template
  // with M missing children add no per-occurrence entries to memory.
  const templates = new Set<string>();
  for (const node of nodes.values()) {
    for (const parent of activeInherits(node)) templates.add(parent);
  }
  const counts = new Map<string, number>();
  const active = new Set<string>();

  const countFor = (path: string): { count: number; cyclic: boolean } => {
    const cached = counts.get(path);
    if (cached !== undefined) return { count: cached, cyclic: false };
    const node = nodes.get(path);
    if (!node) return { count: 0, cyclic: false };
    if (active.has(path)) return { count: 0, cyclic: true };
    const parents = activeInherits(node);
    let count = 0;
    let cyclic = false;
    if (parents.length === 0) {
      for (const name in node.children) {
        if (!Object.hasOwn(node.children, name)) continue;
        const target = node.children[name];
        if (target !== null && !nodes.has(target)) count++;
      }
    } else if (parents.length === 1) {
      active.add(path);
      const base = countFor(parents[0]);
      active.delete(path);
      if (base.cyclic) {
        cyclic = true;
        count = walkMissingChildren(nodes, path, false).count;
      } else {
        count = base.count;
        for (const name in node.children) {
          if (!Object.hasOwn(node.children, name)) continue;
          const inherited = effectiveChild(nodes, parents[0], name);
          if (typeof inherited === 'string' && !nodes.has(inherited)) count--;
          const target = node.children[name];
          if (target !== null && !nodes.has(target)) count++;
        }
      }
    } else {
      count = walkMissingChildren(nodes, path, false).count;
    }
    if (!cyclic && templates.has(path)) counts.set(path, count);
    return { count, cyclic };
  };

  let missing = 0;
  let example = '';
  for (const path of nodes.keys()) {
    if (!composed.has(path)) continue;
    const { count } = countFor(path);
    if (count > 0 && !example) example = walkMissingChildren(nodes, path, true).example;
    missing += count;
  }
  return { missing, example };
}

/**
 * Check the winning links only after resolving aliases and removing subtrees.
 * A deleted target was defined in the input. Conversely, a single-file reader
 * can put an empty placeholder in the output for a target that never existed.
 */
export function warnMissingReferences(
  nodes: ReadonlyMap<string, ChildSource>,
  composed: ReadonlyMap<string, unknown>,
  includeInheritedChildren = false,
): void {
  const children = includeInheritedChildren
    ? countInheritedMissingChildren(nodes, composed)
    : countOwnMissingReferences(nodes, composed, 'children');
  if (children.missing) {
    console.warn(`[ifcx] ${children.missing} reference(s) in children unresolved in the active layers. For example, ${children.example}.`);
  }
  const inherits = countOwnMissingReferences(nodes, composed, 'inherits');
  if (inherits.missing) {
    console.warn(`[ifcx] ${inherits.missing} reference(s) in inherits unresolved in the active layers. For example, ${inherits.example}.`);
  }
}
