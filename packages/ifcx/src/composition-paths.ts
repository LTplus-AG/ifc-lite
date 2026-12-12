// SPDX-License-Identifier: MPL-2.0
import { parsePath } from './path-resolver.js';

interface ChildSource {
  children: Record<string, string | null>;
  inherits: Record<string, string | null>;
}

// Resolve before composition mutates the merged nodes. A local child (including
// a null mask) wins, then the last-listed template with an opinion on the name.
export function resolveCompositionPaths(
  nodes: ReadonlyMap<string, ChildSource>,
  phase: 'all' | 'inherits' | 'children' = 'all',
  maxDepth = Infinity,
) {
  const cache = new Map<string, string | null>();
  const roots = new Map<string, string | null>();
  const updates: Array<[Record<string, string | null>, string, string]> = [];
  for (const node of nodes.values()) {
    const fields = phase === 'all' ? [node.inherits, node.children] : [node[phase]];
    for (const links of fields) {
      for (const [edge, target] of Object.entries(links)) {
        if (typeof target !== 'string' || !target.includes('/') || nodes.has(target)) continue;
        // A cyclic root result is reusable only as a root, never inside
        // another walk with different active ancestors.
        if (!cache.has(target) && !roots.has(target)) roots.set(target, compositionTarget(nodes, target, cache, maxDepth));
        const id = cache.has(target) ? cache.get(target) : roots.get(target);
        if (id) updates.push([links, edge, id]);
      }
    }
  }
  for (const [links, edge, id] of updates) links[edge] = id;
}

function compositionTarget(nodes: ReadonlyMap<string, ChildSource>, target: string, cache: Map<string, string | null>, maxDepth: number) {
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
    const { root, segments } = parsePath(path);
    if (!segments.length) return null;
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
