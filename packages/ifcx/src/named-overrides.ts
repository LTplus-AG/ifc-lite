/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR } from './types.js';
import { childByNames, type ChildSource } from './composition-paths.js';

interface AuthoredNode extends ChildSource { attributes: Record<string, unknown> }

const leftOut = new WeakMap<object, ReadonlySet<string>>();

/**
 * Take out what a layer says of a node by the names that lead to it, such as
 * `wall/Window` where the child `Window` of `wall` is the node `win` (#14937).
 * Layers are composed by the path of a node, so this would become a node of its
 * own and take the place of `win` wherever `wall/Window` is a reference. A path
 * whose names lead nowhere, or to itself, is a node, and so is one with a class.
 * Applying it to `win` would change every other holder of that child as well.
 */
export function leaveOutNamedOverrides(nodes: Map<string, AuthoredNode>, composed: object, maxDepth: number): void {
  // The short paths first: the names of a longer one may lead through them.
  const open = new Set([...nodes].filter(([path, { attributes }]) => path.includes('/') && attributes[ATTR.CLASS] == null)
    .map(([path]) => path).sort((a, b) => a.length - b.length));
  const settled = {
    has: (path: string) => nodes.has(path) && !open.has(path),
    get: (path: string) => (open.has(path) ? undefined : nodes.get(path)),
  };
  const named = new Set<string>();
  for (const path of open) {
    const child = childByNames(settled, path, maxDepth);
    if (child !== null && settled.has(child)) named.add(path);
    else open.delete(path);
  }
  if (!named.size) return;
  for (const path of named) nodes.delete(path);
  leftOut.set(composed, named);
  const [first] = named;
  console.warn(`[ifcx] ${named.size} node(s) of the layers are left out, since their path is made of child names, for example ${first}. Use the path of the child itself`);
}

/** The paths {@link leaveOutNamedOverrides} took out of a composition. */
export const namedOverridesOf = (composed: object): ReadonlySet<string> => leftOut.get(composed) ?? new Set();
