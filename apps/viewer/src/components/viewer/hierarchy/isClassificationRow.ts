/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TreeNode } from './types.js';

/** A classification or reference row, as opposed to an IfcGroup row. */
export function isClassificationRow(node: Pick<TreeNode, 'type' | 'ifcType'>): boolean {
  return node.type === 'group' && (node.ifcType === 'IfcClassification' || node.ifcType === 'IfcClassificationReference');
}
