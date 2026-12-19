/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import { ownKeys } from './carrier.js';
import { paramRecord } from './inputs-hash.js';

const TYPE_CLASS = /^Ifc\w*Type$/;
const TYPE_KEYS = ['ifcxparam::row', 'ifcxparam::catalog'];

function classCode(node: ComposedNode): string | undefined {
  const code = paramRecord(node.attributes.get(ATTR.CLASS))?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Paths of the type nodes, as the ifcx-param carrier defines them: a node an
 * occurrence inherits through a `*Type` edge, or a node with no `*Type` edge of
 * its own that has a `*Type` class, `ifcxparam::row` or `ifcxparam::catalog`.
 * The two keys are read from the node's own attributes, since an occurrence
 * composes its type's keys.
 */
export function typeNodePaths(composed: ReadonlyMap<string, ComposedNode>): Set<string> {
  const paths = new Set<string>();
  for (const node of composed.values()) {
    const code = classCode(node);
    let typed = false;
    for (const [edge, target] of Object.entries(node.inherits ?? {})) {
      if (!edge.endsWith('Type')) continue;
      typed = true;
      if (code !== undefined && target !== node.path) paths.add(target);
    }
    if (typed) continue;
    const own = ownKeys(node);
    if ((code !== undefined && TYPE_CLASS.test(code)) || TYPE_KEYS.some(key => own.has(key))) paths.add(node.path);
  }
  return paths;
}
