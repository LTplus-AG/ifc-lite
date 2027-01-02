/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { TreeNode } from './types';
import { findNodePath } from './findNodePath';

/** A node this reveal feature can land a selection on — the same leaf, material
 *  and classification-member rows both `useRevealGlobalId` below and `useRevealSelection`'s cheap
 *  already-visible check (#5881 perf review) match against, so the two
 *  never drift out of sync. */
export function matchesRevealTarget(node: TreeNode, globalId: number): boolean {
  // The element's own row: a part of an assembly may be classified elsewhere.
  if (node.type === 'group-member') return node.followsSelection === true && node.globalIds[0] === globalId;
  return (node.type === 'element' || node.type === 'IfcSpace' || node.type === 'IfcSpatialZone'
    || node.type === 'material-group')
    && node.globalIds.includes(globalId);
}

/** Reveal a selection made outside the tree (viewport click, search, BCF,
 *  context menu): find the node under the ACTIVE grouping's fully expanded
 *  projection, built lazily by `getExpandedTree`, via `findNodePath` (reusing `filterNodes`'s
 *  ancestor walk, not a second one), and expand only the ancestors that are
 *  missing so an already-visible target doesn't trigger a needless render
 *  (#5881). */
export function useRevealGlobalId(
  getExpandedTree: () => TreeNode[],
  expandedNodes: Set<string>,
  setExpandedNodes: Dispatch<SetStateAction<Set<string>>>,
): (globalId: number) => string | null {
  return useCallback((globalId: number): string | null => {
    const found = findNodePath(getExpandedTree(), (node) => matchesRevealTarget(node, globalId));
    if (!found) return null;
    if (found.ancestorIds.some((id) => !expandedNodes.has(id))) {
      setExpandedNodes((prev) => {
        const next = new Set(prev);
        for (const id of found.ancestorIds) next.add(id);
        return next;
      });
    }
    return found.targetId;
  }, [getExpandedTree, expandedNodes, setExpandedNodes]);
}
