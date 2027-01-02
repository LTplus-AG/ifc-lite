/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Removed children (#14459).
 *
 * A later opinion takes a child away by setting its edge to `null`. The child
 * then leaves the model with its subtree; it does not become a root. Both
 * composers note the edges a node loses while they merge its opinions, and
 * settle on the final composed result:
 *
 * - a node goes when nothing in the final result holds it and every edge it
 *   lost was lost to a `null`, and so does everything only such nodes hold,
 * - a node displaced by another target on one of its edges always stays, as a
 *   root if nothing holds it: files that know nothing of each other can use one
 *   edge name for different children. An alias (`q/c`) counts for the child it
 *   named. A node that never had a parent stays too,
 * - a node that is still held, or held somewhere else by now, stays there,
 * - a node whose former parents all hang below it now is not removed: parent
 *   and child changed places, and the node is the new root. A former parent
 *   outside that removed its edge to either of them still removes both.
 *
 * `inherits` is not a parent edge. It does keep a type or material definition
 * that a remaining node uses, since that node still refers to it.
 */

import { type ComposedNode } from './types.js';
import { ifcClassCode, isMaterialEdge, materialDefinitions } from './definitions.js';
import { nameStarts, slashNodes, type NameStart } from './child-names.js';
import { missingReferences, removedNodes } from './param/carrier.js';
import { isOccurrenceOf, typeNodes } from './param/type-node.js';

export interface LostEdges {
  /**
   * The edges each child lost, by holder and edge name: `true` where a `null`
   * removed the edge, `false` where it points at another node. The last loss of
   * an edge counts. Whether the holder has the child again is for the end result.
   */
  children: Map<string, Map<string, Map<string, boolean>>>;
  /** What each node inherited before. Lost aliases may lead through it. */
  inherits: Map<string, Set<string>>;
}

export const noLostEdges = (): LostEdges => ({ children: new Map(), inherits: new Map() });

interface AuthoredNode {
  path: string;
  children: Record<string, string | null>;
  inherits: Record<string, string | null>;
}

function noteLostChild(lost: LostEdges, child: string, holder: string, name: string, byNull: boolean): void {
  let holders = lost.children.get(child);
  if (!holders) lost.children.set(child, holders = new Map());
  let names = holders.get(holder);
  if (!names) holders.set(holder, names = new Map());
  names.set(name, byNull);
}

function defineOwnEdge(
  target: Record<string, string | null>,
  name: string,
  value: string | null,
): void {
  Object.defineProperty(target, name, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Lay stronger child opinions over a node's weaker ones and note every edge a child loses. */
export function mergeChildren(
  node: Pick<AuthoredNode, 'path' | 'children'>,
  stronger: Readonly<Record<string, string | null>>,
  lost: LostEdges,
): void {
  for (const [name, child] of Object.entries(stronger)) {
    if (child !== null && typeof child !== 'string') continue;
    const previous = Object.hasOwn(node.children, name) ? node.children[name] : null;
    if (typeof previous === 'string' && previous !== child) noteLostChild(lost, previous, node.path, name, child === null);
    defineOwnEdge(node.children, name, child);
  }
}

/** The same for `inherits`, where a `null` takes the edge away altogether. */
export function mergeInherits(
  node: Pick<AuthoredNode, 'path' | 'inherits'>,
  stronger: Readonly<Record<string, string | null>>,
  lost: LostEdges,
): void {
  for (const [name, target] of Object.entries(stronger)) {
    if (target !== null && typeof target !== 'string') continue;
    const previous = Object.hasOwn(node.inherits, name) ? node.inherits[name] : null;
    if (typeof previous === 'string' && previous !== target) {
      const former = lost.inherits.get(node.path);
      if (former) former.add(previous);
      else lost.inherits.set(node.path, new Set([previous]));
    }
    if (target === null) delete node.inherits[name];
    else defineOwnEdge(node.inherits, name, target);
  }
}

/** Whether a `null` removed any of these edges. */
const byNull = (holders: ReadonlyMap<string, ReadonlyMap<string, boolean>>): boolean =>
  [...holders.values()].some(names => [...names.values()].includes(true));

const NONE: ReadonlySet<string> = new Set();
const MAX_WORK = 1_048_576;
/** For one alias, the same number as in `resolveChildPaths`. */
const MAX_ALIAS_STEPS = 65_536;

/** What is left of an alias to follow, and every node or further alias where that much was left. */
interface Rest {
  name: string;
  next: Rest | null;
  seen: Set<string>;
}

/**
 * Note a child that an alias (`q/c`) named as lost too, where that alias points
 * at another node now. Call it before any path is resolved. The edges an alias
 * led through may be lost themselves, so it follows every edge there ever was
 * and notes each node it may have named: a node too many is better than one
 * lost. Aliases a `null` removed need no such note, they keep nothing.
 */
export function noteLostAliases(nodes: ReadonlyMap<string, AuthoredNode>, lost: LostEdges): void {
  const aliases = [...lost.children].filter(([target]) => target.includes('/') && !nodes.has(target));
  // Without a removal nothing can go, so there is nothing to keep either.
  if (!aliases.length || ![...lost.children.values()].some(byNull)) return;

  const formerChildren = new Map<string, Map<string, string[]>>();
  for (const [child, holders] of lost.children) {
    for (const [holder, edges] of holders) {
      let byName = formerChildren.get(holder);
      if (!byName) formerChildren.set(holder, byName = new Map());
      for (const name of edges.keys()) {
        const children = byName.get(name);
        if (children) children.push(child);
        else byName.set(name, [child]);
      }
    }
  }

  const slashed = slashNodes(nodes.keys());
  const parsed = new Map<string, NameStart[]>();
  let work = 0;
  /** Every node the alias may have named, or nothing where that takes more than `limit`. */
  function namedBy(alias: string, limit: number): Set<string> | undefined {
    const named = new Set<string>();
    const steps: { at: string; rest: Rest }[] = [{ at: alias, rest: { name: '', next: null, seen: new Set() } }];
    for (let step = steps.pop(); step; step = steps.pop()) {
      const { at, rest } = step;
      if (rest.seen.has(at)) continue;
      rest.seen.add(at);
      if (at.includes('/') && !nodes.has(at)) {
        let starts = parsed.get(at);
        if (!starts) parsed.set(at, starts = [...nameStarts(at, slashed)]);
        // Count before anything is stored: a short file can name long paths again and again.
        for (const { root, segments } of starts) {
          if ((work += segments.length + 1) > limit) return undefined;
          if (segments.length) steps.push({ at: root, rest: segments.reduceRight<Rest>((next, name) => ({ name, next, seen: new Set() }), rest) });
        }
      } else if (!rest.next) {
        named.add(at);
      } else {
        const node = nodes.get(at);
        const child = node && Object.hasOwn(node.children, rest.name) ? node.children[rest.name] : null;
        const children = formerChildren.get(at)?.get(rest.name) ?? [];
        const templates = Object.values(node?.inherits ?? {});
        const formerTemplates = lost.inherits.get(at) ?? NONE;
        if ((work += 1 + children.length + templates.length + formerTemplates.size) > limit) return undefined;
        if (typeof child === 'string') steps.push({ at: child, rest: rest.next });
        for (const target of children) steps.push({ at: target, rest: rest.next });
        for (const target of templates) if (typeof target === 'string') steps.push({ at: target, rest });
        for (const target of formerTemplates) steps.push({ at: target, rest });
      }
    }
    return named;
  }

  for (const [alias, holders] of aliases) {
    const displaced = [...holders].flatMap(([holder, edges]) => [...edges].filter(([, removed]) => !removed).map(([name]) => [holder, name]));
    if (!displaced.length) continue;
    const named = namedBy(alias, Math.min(work + MAX_ALIAS_STEPS, MAX_WORK));
    if (!named || (work += named.size * displaced.length) > MAX_WORK) {
      // Without the notes nobody can say which child was removed for good.
      console.warn('[ifcx] A lost child path takes too long to follow; children removed with null are kept');
      lost.children.clear();
      return;
    }
    for (const child of named) for (const [holder, name] of displaced) noteLostChild(lost, child, holder, name, false);
  }
}

type Next = (path: string) => Iterable<string>;

/** `seen` plus everything reachable from `starts`. A Set also iterates what is added on the way. */
function reach(starts: Iterable<string>, next: Next): Set<string> {
  const seen = new Set(starts);
  for (const path of seen) for (const target of next(path)) seen.add(target);
  return seen;
}

/** Depth-first finishing order, iterative and linear in the edges. */
function finishingOrder(paths: Iterable<string>, next: Next): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const start of paths) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [{ path: start, targets: next(start)[Symbol.iterator]() }];
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const step = frame.targets.next();
      if (step.done) {
        order.push(frame.path);
        stack.pop();
      } else if (!seen.has(step.value)) {
        seen.add(step.value);
        stack.push({ path: step.value, targets: next(step.value)[Symbol.iterator]() });
      }
    }
  }
  return order;
}

/**
 * The composed nodes in groups that lead to one another over final and former
 * edges together. Almost every group is a single node; a larger one is a cycle,
 * or a parent and child that changed places.
 */
function* mutualGroups(composed: ReadonlyMap<string, unknown>, below: Next, above: Next): Generator<Set<string>> {
  const grouped = new Set<string>();
  for (const path of finishingOrder(composed.keys(), below).reverse()) {
    if (grouped.has(path)) continue;
    const group = reach([path], member => [...above(member)].filter(at => composed.has(at) && !grouped.has(at)));
    for (const member of group) grouped.add(member);
    yield group;
  }
}

type Edges = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Whether `top`, which nothing holds any more, is above everything it was once
 * below. A former parent outside that part still removes it when the edge it
 * removed led to `top`, directly or through nodes that now hang below `top`.
 * Any such node leads to `top` and back, so looking inside its group is enough.
 * Out of `budget`, the answer is yes: a node too many is better than one lost.
 */
function isNowOnTop(
  top: string, group: ReadonlySet<string>, children: Edges, parents: Edges, former: Edges, budget: { work: number },
): boolean {
  // Walk the smaller side: many tops can share one node, which then has them all as parents.
  const common = (targets: ReadonlySet<string> = NONE, scope: ReadonlySet<string>): string[] => {
    const [few, many] = targets.size < scope.size ? [targets, scope] : [scope, targets];
    budget.work -= few.size;
    return budget.work < 0 ? [] : [...few].filter(path => many.has(path));
  };
  const under = reach([top], path => common(children.get(path), group));
  const ledToTop = reach([top], path => [...common(parents.get(path), under), ...common(former.get(path), under)]);
  for (const path of ledToTop) {
    if (budget.work < 0) return true;
    for (const holder of former.get(path) ?? NONE) if (!under.has(holder)) return false;
  }
  return true;
}

/** Whether `node` inherits `target` as a type or as its material. */
function definitionUse(composed: ReadonlyMap<string, ComposedNode>) {
  const types = typeNodes(composed);
  const materials = materialDefinitions(composed);
  return (node: ComposedNode, edge: string, target: string): boolean => {
    if (isMaterialEdge(edge) && materials.has(target)) return true;
    if (!types.has(target)) return false;
    // A node of a type class (`IfcWallType`) is a type under any edge; `typeNodes` gives it its own class.
    const own = ifcClassCode(composed.get(target));
    return (own !== undefined && types.get(target) === own) || isOccurrenceOf(node, target);
  };
}

/**
 * Take the removed children out of `composed`, in place. Call it after
 * `applyTombstones`: a deleted node still takes all it holds with it, whether
 * or not it was itself below a removed one.
 */
export function dropRemovedChildren(composed: Map<string, ComposedNode>, { children: lost }: LostEdges): void {
  if (![...lost].some(([path, holders]) => composed.has(path) && byNull(holders))) return;

  // By path, not by object: composition leaves stubs with no children where it cuts a cycle.
  const children = new Map<string, Set<string>>();
  const parents = new Map<string, Set<string>>();
  const formerChildren = new Map<string, Set<string>>();
  const link = (edges: Map<string, Set<string>>, from: string, to: string): void => {
    const targets = edges.get(from);
    if (targets) targets.add(to);
    else edges.set(from, new Set([to]));
  };
  for (const node of composed.values()) {
    for (const child of node.children.values()) {
      if (child.path === node.path) continue;
      link(children, node.path, child.path);
      link(parents, child.path, node.path);
    }
  }
  const formerParents = new Map<string, Set<string>>();
  const displaced = new Set<string>();
  for (const [child, holders] of lost) {
    if (!composed.has(child)) continue;
    for (const [holder, names] of holders) {
      // An edge to the node itself never placed it under anything. And the holder
      // may have the child again, or by another name.
      if (holder === child || parents.get(child)?.has(holder)) continue;
      if ([...names.values()].includes(false)) {
        displaced.add(child);
        continue;
      }
      link(formerParents, child, holder);
      link(formerChildren, holder, child);
    }
  }
  const from = (edges: Edges): Next => path => edges.get(path) ?? NONE;
  const childrenOf = from(children);
  const parentsOf = from(parents);
  const formerParentsOf = from(formerParents);
  const formerChildrenOf = from(formerChildren);
  const above: Next = path => [...parentsOf(path), ...formerParentsOf(path)];

  const budget = { work: MAX_WORK };
  const neverHeld: string[] = [];
  const onTop: string[] = [];
  const removed: string[] = [];
  for (const group of mutualGroups(composed, path => [...childrenOf(path), ...formerChildrenOf(path)], above)) {
    // A former parent that is gone (deleted) is in no group: it did hold the node from outside.
    if ([...group].every(path => [...above(path)].every(holder => group.has(holder)))) {
      for (const path of group) neverHeld.push(path);
    }
    for (const path of group) {
      if (!formerParents.has(path) || parents.has(path) || displaced.has(path)) continue;
      const stays = group.size > 1 && isNowOnTop(path, group, children, parents, formerParents, budget);
      (stays ? onTop : removed).push(path);
    }
  }
  if (budget.work < 0) console.warn('[ifcx] Too many nodes changed places with their parents; some removed ones may be kept');
  const gone = reach(removed, childrenOf);
  const roots = [...displaced, ...neverHeld.filter(path => !gone.has(path)), ...onTop];

  const usesDefinition = definitionUse(composed);
  const kept = reach(roots, path => {
    const node = composed.get(path);
    const definitions = Object.entries(node?.inherits ?? {})
      .filter(([edge, target]) => composed.has(target) && usesDefinition(node!, edge, target))
      .map(([, target]) => target);
    return [...childrenOf(path), ...definitions];
  });
  const held = new Set<string>();
  for (const [path, node] of composed) {
    if (kept.has(path)) continue;
    composed.delete(path);
    if (!missingReferences.has(node)) held.add(path);
  }
  removedNodes.set(composed, held);
}
