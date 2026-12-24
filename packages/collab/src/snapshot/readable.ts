/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { withOlderAttributeEdits } from './older-attribute-edits.js';

function withCurrentAttributes(node: IfcxNode): IfcxNode {
  if (!node.attributes) return node;
  const current = withOlderAttributeEdits(node.attributes);
  if (current === node.attributes) return node;
  return { ...node, attributes: Object.fromEntries(Object.entries(current).filter(([, value]) => value !== null)) };
}

/**
 * A room's snapshot with everything in the place an IFCX reader looks for it.
 *
 * `snapshotToIfcx` writes the document as it is, so that it can be seeded again. Some of what viewers put there is in a
 * form only they know: this is for a file, or a model, that something else reads.
 */
export function readableSnapshot(file: IfcxFile): IfcxFile {
  return { ...file, data: file.data.map(withCurrentAttributes) };
}
