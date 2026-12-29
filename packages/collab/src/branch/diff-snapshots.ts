/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFCLITE_ATTR, type IfcxFile, type IfcxNode } from '@ifc-lite/ifcx';
import { nodesByPath } from '../snapshot/decode-node.js';
import type { HistoryDiff } from './history.js';

/** Paths one of two snapshots has, or has different. A path is all its nodes; one that the last word on it deletes is not there. */
export function diffSnapshots(from: IfcxFile, to: IfcxFile): Pick<HistoryDiff, 'added' | 'removed' | 'changed'> {
  const [before, after] = [from, to].map(file => {
    const paths = new Map<string, IfcxNode[]>();
    for (const node of nodesByPath(file.data ?? [])) {
      const deleted = node.map(({ attributes }) => attributes?.[IFCLITE_ATTR.DELETED]).filter(opinion => opinion !== undefined);
      if (deleted.at(-1) !== true) paths.set(node[0].path, node);
    }
    return paths;
  });
  const added = [...after.keys()].filter(path => !before.has(path));
  const removed = [...before.keys()].filter(path => !after.has(path));
  const changed = [...after.keys()].filter(path =>
    before.has(path) && JSON.stringify(after.get(path)) !== JSON.stringify(before.get(path)));
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}
