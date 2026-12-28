/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Paths made of child names, such as `wall/Window` where the child `Window` of
 * `wall` is the node `win` (#14937).
 *
 * As a reference such a path leads to `win`. As an entry of a layer it is left
 * out: layers are composed by the path of a node, so it would become a node of
 * its own and take the place of `win` wherever `wall/Window` is a reference.
 * Which entries are left out is decided from the layers as they are written,
 * before anything is merged. In doubt an entry is left out.
 */

import { ATTR, type IfcxNode } from './types.js';

type Has = { has(path: string): boolean };
type Layers = readonly { nodesByPath: ReadonlyMap<string, readonly IfcxNode[]> }[];

/** Characters compared to find the nodes one path starts with. */
const MAX_PREFIX_WORK = 65_536;
/** Names followed from the shorter nodes one reference starts with. */
const MAX_START_NAMES = 65_536;
/** Templates read and asked for a name, for all entries together. */
const MAX_INHERIT_WORK = 4_194_304;

const NONE: ReadonlySet<string> = new Set();
const leftOut = new WeakMap<object, ReadonlySet<string>>();

export const splitNames = (names: string): string[] => names.split('/').filter((name) => name.length > 0);

/** The lengths of these paths, so that `longestNodeBefore` compares only where a node can end. */
export const pathLengths = (paths: Iterable<string>): Set<number> => {
  const lengths = new Set<number>();
  for (const path of paths) lengths.add(path.length);
  return lengths;
};

/** The longest path of a node that `path` starts with, up to one of its slashes. `null` where that takes more than `limit`. */
export function longestNodeBefore(path: string, nodes: Has, lengths: ReadonlySet<number>, limit = Infinity): string | null | undefined {
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    if (!lengths.has(end)) continue;
    if ((limit -= end) < 0) return null;
    const node = path.slice(0, end);
    if (nodes.has(node)) return node;
  }
  return undefined;
}

/** The nodes that have a slash in their own path, for `nameStarts`. */
export function slashNodes(paths: Iterable<string>): { has: Has['has']; lengths: ReadonlySet<number> } {
  const nodes = new Set<string>();
  for (const path of paths) if (path.includes('/')) nodes.add(path);
  return { has: (path) => nodes.has(path), lengths: pathLengths(nodes) };
}

export interface NameStart { root: string; segments: string[] }

/**
 * Where the names in a reference can start: at each node with a slash in its
 * own path, such as `/wall` in `/wall/Window`, the longest first, then at the
 * text before the first slash. A shorter start counts where a longer one leads
 * nowhere. A path with very many names is followed from the longest nodes only.
 * One start at a time, so that a long path is not held once per node.
 */
export function* nameStarts(path: string, slashed: ReturnType<typeof slashNodes>): Generator<NameStart> {
  const first = path.indexOf('/');
  if (first < 0) return;
  const names = splitNames(path);
  const starts = [{ root: path.slice(0, first), from: first > 0 ? 1 : 0 }];
  let from = starts[0].from;
  for (let end = first; end >= 0; end = path.indexOf('/', end + 1)) {
    if (end > first && path[end - 1] !== '/') from++;
    if (!slashed.lengths.has(end)) continue;
    const root = path.slice(0, end);
    if (slashed.has(root)) starts.push({ root, from });
  }
  let work = MAX_START_NAMES;
  for (let i = starts.length - 1; i >= 0; i--) {
    const { root, from } = starts[i];
    // The longest node and the text before the first slash are always tried.
    if (i > 0 && i < starts.length - 1 && (work -= names.length - from) < 0) continue;
    yield { root, segments: names.slice(from) };
  }
}

interface Edges {
  children: Map<string, Set<string | null>>;
  inherits: Set<string>;
}

/** The entries whose path is made of child names. The result does not depend on the order of layers or entries. */
export function pathsLeftOut(layers: Layers): ReadonlySet<string> {
  const entries = (path: string): IfcxNode[] => layers.flatMap(({ nodesByPath }) => [...(nodesByPath.get(path) ?? [])]);
  const classless = new Set<string>();
  for (const { nodesByPath } of layers) {
    for (const path of nodesByPath.keys()) {
      if (path.includes('/') && !classless.has(path) && entries(path).every(({ attributes }) => attributes?.[ATTR.CLASS] == null)) classless.add(path);
    }
  }
  if (!classless.size) return NONE;

  const defined: Has = { has: (path) => layers.some(({ nodesByPath }) => nodesByPath.has(path)) };
  const lengths = new Set(layers.flatMap(({ nodesByPath }) => [...pathLengths(nodesByPath.keys())]));
  const edgesByPath = new Map<string, Edges>();
  /** Every edge any layer gives a node, also those another layer replaces or removes. */
  const edgesOf = (path: string): Edges => {
    let edges = edgesByPath.get(path);
    if (edges) return edges;
    edgesByPath.set(path, edges = { children: new Map(), inherits: new Set() });
    for (const { children, inherits } of entries(path)) {
      for (const [name, target] of Object.entries(children ?? {})) {
        const targets = edges.children.get(name);
        if (targets) targets.add(target);
        else edges.children.set(name, new Set([target]));
      }
      for (const target of Object.values(inherits ?? {})) if (typeof target === 'string') edges.inherits.add(target);
    }
    return edges;
  };

  const out = new Set<string>();
  /** Entries that only what a node inherits can decide. */
  const open = new Map<string, { node: string; name: string }>();
  // Shorter paths first: what is below an entry that is left out goes with it.
  const byLength = [...classless].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  for (const path of byLength) {
    const node = longestNodeBefore(path, defined, lengths, MAX_PREFIX_WORK);
    if (node === undefined) continue;
    if (node === null || out.has(node)) {
      out.add(path);
      continue;
    }
    const [name] = splitNames(path.slice(node.length));
    if (name === undefined) continue;
    const { children, inherits } = edgesOf(node);
    const targets = children.get(name);
    if (open.has(node) || (!targets && inherits.size)) open.set(path, { node, name });
    else if (targets && !targets.has(path)) out.add(path);
  }

  // Follow exact paths only. A template that may be left out itself, or that is named by child names, is in doubt.
  const settled = (path: string): boolean => defined.has(path) && !out.has(path) && !open.has(path);
  let work = MAX_INHERIT_WORK;
  const templatesOf = new Map<string, ReadonlySet<string> | null>();
  const templates = (node: string): ReadonlySet<string> | null => {
    let found = templatesOf.get(node);
    if (found !== undefined) return found;
    const seen = new Set<string>();
    const next = [node];
    found = seen;
    for (let at = next.pop(); at !== undefined && found; at = next.pop()) {
      for (const target of edgesOf(at).inherits) {
        if (--work < 0) found = null;
        else if (settled(target)) {
          if (!seen.has(target)) next.push(target);
          seen.add(target);
        } else if (target.includes('/')) found = null;
        if (!found) break;
      }
    }
    templatesOf.set(node, found);
    return found;
  };
  const isNode = (path: string, node: string, name: string): boolean => {
    const own = edgesOf(node).children.get(name);
    if (own) return own.has(path);
    const inherited = templates(node);
    if (!inherited || (work -= inherited.size) < 0) return false;
    const targets = [...inherited].flatMap((template) => edgesOf(template).children.get(name) ?? []);
    return !targets.length || targets.some((named) => named.has(path));
  };
  for (const [path, { node, name }] of open) if (out.has(node) || !isNode(path, node, name)) out.add(path);
  return out;
}

/** Note what a composition was made without, and say so. */
export function reportLeftOut(composed: object, paths: ReadonlySet<string>): void {
  if (!paths.size) return;
  leftOut.set(composed, paths);
  const [first] = paths;
  console.warn(`[ifcx] ${paths.size} node(s) of the layers are left out, since their path is made of child names, for example ${first}. Use the path of the child itself`);
}

/** The paths a composition was made without. */
export const leftOutOf = (composed: object): ReadonlySet<string> => leftOut.get(composed) ?? NONE;
