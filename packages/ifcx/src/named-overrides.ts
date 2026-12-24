/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a layer says of a node by the names that lead to it, such as `wall/Window`
 * where the child `Window` of `wall` is the node `win` (#14937).
 *
 * Layers are composed by the path of a node, so such an entry would become a node
 * of its own and take the place of `win` wherever `wall/Window` is a reference. It
 * is left out instead. Applying it to `win` would change every other holder of
 * that child as well. A path is a node where its names lead nowhere, to itself or
 * in a circle, or where a layer gives it a class.
 */

import { ATTR } from './types.js';
import { parsePath } from './path-resolver.js';

type Children = Readonly<Record<string, string | null>>;
type Nodes = ReadonlyMap<string, { children: Children }>;

const leftOut = new WeakMap<object, ReadonlySet<string>>();

/** The paths that may be made of child names: those with a slash that no layer gives a class. */
export const possibleNames = (nodes: ReadonlyMap<string, { attributes: Record<string, unknown> }>): Set<string> =>
  new Set([...nodes].filter(([path, { attributes }]) => path.includes('/') && attributes[ATTR.CLASS] == null).map(([path]) => path));

/** Those of `candidates` whose names lead to another node. `nodes` holds the children inherited as well. */
export function namedOverrides(nodes: Nodes, candidates: ReadonlySet<string>): Set<string> {
  // The node each candidate and each reference by names stands for. Every one is followed once.
  const settled = new Map<string, string | null>();
  const known = (ref: string): boolean => settled.has(ref) || !ref.includes('/') || (nodes.has(ref) && !candidates.has(ref));
  const nodeAt = (ref: string): string | null => (settled.has(ref) ? settled.get(ref)! : nodes.has(ref) ? ref : null);

  for (const candidate of candidates) {
    if (settled.has(candidate)) continue;
    const start = (path: string) => ({ path, at: parsePath(path).root as string | null, names: parsePath(path).segments, next: 0, circular: false });
    const walks = [start(candidate)];
    const active = new Map([[candidate, 0]]);
    while (walks.length) {
      const walk = walks[walks.length - 1];
      if (walk.at !== null && !known(walk.at)) {
        const since = active.get(walk.at);
        if (since === undefined) {
          active.set(walk.at, walks.length);
          walks.push(start(walk.at));
          continue;
        }
        // All that is being followed since then is on the circle.
        for (const open of walks.slice(since)) open.circular = true;
        walk.at = null;
      }
      const node = walk.at === null ? null : nodeAt(walk.at);
      if (node !== null && walk.next < walk.names.length) {
        const children = nodes.get(node)?.children ?? {};
        const name = walk.names[walk.next++];
        walk.at = Object.hasOwn(children, name) ? children[name] : null;
        continue;
      }
      const found = walk.names.length && !walk.circular ? node : null;
      settled.set(walk.path, found ?? (candidates.has(walk.path) ? walk.path : null));
      active.delete(walk.path);
      walks.pop();
    }
  }
  return new Set([...candidates].filter((path) => settled.get(path) !== path));
}

/** Note what a composition was made without, and say so. */
export function reportNamedOverrides(composed: object, paths: ReadonlySet<string>): void {
  if (!paths.size) return;
  leftOut.set(composed, paths);
  const [first] = paths;
  console.warn(`[ifcx] ${paths.size} node(s) of the layers are left out, since their path is made of child names, for example ${first}. Use the path of the child itself`);
}

/** The paths a composition was made without. */
export const namedOverridesOf = (composed: object): ReadonlySet<string> => leftOut.get(composed) ?? new Set();
