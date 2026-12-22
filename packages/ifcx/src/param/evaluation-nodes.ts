/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ComposedNode } from '../types.js';
import { ownOpinions } from './carrier.js';
import { CarrierError, PARAM_BAKED, PARAM_DERIVED } from './inputs-hash.js';
import { jcsCanonicalString } from './jcs.js';

/** Keys that hold a result, a document or geometry. The values of an occurrence never depend on them. */
const UNREAD = new Set([PARAM_DERIVED, PARAM_BAKED, 'ifcxparam::bakeProfile', 'ifcxparam::definition', 'ifcxparam::mesh']);

/**
 * The occurrence and every node its `inherits` edges reach, as JSON: `{"<path>": {"attributes", "inherits"}}`, each
 * with what the node states itself. The evaluator composes them again, so that it can say which node holds a wrong
 * value. Call it for a node `carrier` accepts: its edges then lead to nodes of the scene and never in a circle.
 */
export function evaluationNodes(occurrence: ComposedNode, scene: ReadonlyMap<string, ComposedNode>): string {
  const nodes = new Map<string, { attributes: Record<string, unknown>; inherits: Readonly<Record<string, string>> }>();
  const queue = [occurrence];
  for (const node of queue) {
    if (nodes.has(node.path)) continue;
    const own = ownOpinions(node);
    if (node.inherits && !own) throw new CarrierError('unverified', node.path);
    const attributes = Object.fromEntries([...node.attributes]
      .filter(([key]) => !key.startsWith('usd::') && !UNREAD.has(key) && (!own || own.keys.has(key))));
    // Composition has resolved these. The authored edges can still be paths through children.
    const inherits = node.inherits ?? {};
    nodes.set(node.path, { attributes, inherits });
    for (const path of Object.values(inherits)) {
      const parent = scene.get(path);
      if (!parent) throw new CarrierError('unverified', path);
      queue.push(parent);
    }
  }
  return jcsCanonicalString(Object.fromEntries(nodes));
}
