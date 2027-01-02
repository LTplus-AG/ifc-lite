/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import type * as Y from 'yjs';
import { withOlderAttributeEdits } from './older-attribute-edits.js';
import { addRelationChildren, relationChildren } from './relation-children.js';
import { resolveTreeConflicts } from './tree-conflict.js';
import { roomTreeRules } from './tree-rules.js';

function withCurrentAttributes(node: IfcxNode): IfcxNode {
  if (!node.attributes) return node;
  const current = withOlderAttributeEdits(node.attributes);
  // Keep null entries intact: IFCX composition consumes them as attribute-removal masks.
  return current === node.attributes ? node : { ...node, attributes: current };
}

/**
 * A room's snapshot with everything in the place an IFCX reader looks for it: attribute edits of older viewers, and the
 * place in the tree of elements added after sharing, which the room has as relationship records. An element that several
 * people moved at once is in one place. With the document that `file` was written from, it is the place where an editor
 * puts it: a snapshot alone does not say what was in the original file, or which edit came after which.
 *
 * `snapshotToIfcx` writes the document as it is, so that it can be seeded again. Some of what viewers put there is in a
 * form only they know: this is for a file, or a model, that something else reads.
 */
export function readableSnapshot(file: IfcxFile, doc?: Y.Doc): IfcxFile {
  const current = { ...file, data: file.data.map(withCurrentAttributes) };
  return addRelationChildren(resolveTreeConflicts(current, doc && roomTreeRules(doc)));
}

/**
 * The same for `layer`, which has only a part of the entities in `whole`, both as `snapshotToIfcx` writes them. The
 * parent of an element in the layer can be missing from it, as one that someone else made, so places are read off the
 * whole room. The layer gets those that its own relationship records give.
 */
export function readableLayer(layer: IfcxFile, whole: IfcxFile): IfcxFile {
  const own = new Set(layer.data.map(({ path }) => path));
  return { ...layer, data: [...layer.data.map(withCurrentAttributes), ...relationChildren(whole, (relation) => own.has(relation))] };
}
