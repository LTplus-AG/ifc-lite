/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFCLITE_ATTR, type IfcxFile } from '@ifc-lite/ifcx';
import { groupNodesByPath } from '../snapshot/decode-node.js';
import type { HistoryDiff } from './history.js';

/** Paths one of two snapshots has, or has different. A path is all its nodes; one that the last word on it deletes is not there. */
export function diffSnapshots(from: IfcxFile, to: IfcxFile): Pick<HistoryDiff, 'added' | 'removed' | 'changed'> {
  const [before, after] = [from, to].map(file => {
    const paths = groupNodesByPath(file.data ?? []);
    paths.forEach((nodes, path) => {
      let deleted = false;
      for (const node of nodes) {
        const opinion = node.attributes?.[IFCLITE_ATTR.DELETED];
        if (opinion !== undefined) deleted = opinion === true;
      }
      if (deleted) paths.delete(path);
    });
    return paths;
  });
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [path, nodes] of after) {
    const previous = before.get(path);
    if (!previous) added.push(path);
    else if (JSON.stringify(nodes) !== JSON.stringify(previous)) changed.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) removed.push(path);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}
