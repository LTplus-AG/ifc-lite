/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TreeNode } from './types';

interface Branch {
  node: TreeNode;
  children: Branch[];
}

/** Index the fully built pre-order tree once. Expansion then visits only rows
 * that can be shown; a collapsed subtree never enters the toggle path. */
export function indexHierarchyTree(nodes: readonly TreeNode[]): readonly Branch[] {
  const roots: Branch[] = [];
  const ancestors: Branch[] = [];
  for (const node of nodes) {
    ancestors.length = node.depth;
    const branch: Branch = { node, children: [] };
    if (node.depth === 0) {
      roots.push(branch);
    } else {
      const parent = ancestors[node.depth - 1];
      if (!parent) throw new Error(`Hierarchy node ${node.id} has no parent at depth ${node.depth - 1}`);
      parent.children.push(branch);
    }
    ancestors[node.depth] = branch;
  }
  return roots;
}

/** Preserve the builders' row order and expansion semantics without calling
 * a builder or scanning the children of a collapsed branch. */
export function flattenVisibleHierarchy(
  roots: readonly Branch[],
  expanded: ReadonlySet<string>,
): TreeNode[] {
  const visible: TreeNode[] = [];
  const pending: Branch[] = new Array(roots.length);
  for (let i = 0; i < roots.length; i++) pending[i] = roots[roots.length - 1 - i];
  while (pending.length > 0) {
    const branch = pending.pop()!;
    const { node } = branch;
    // A builder may deliberately keep a row unexpandable (Materials, the
    // Models divider). Its full-tree isExpanded value remains authoritative.
    const isExpanded = node.isExpanded && expanded.has(node.id);
    visible.push(node.isExpanded === isExpanded ? node : { ...node, isExpanded });
    if (isExpanded) {
      for (let i = branch.children.length - 1; i >= 0; i--) pending.push(branch.children[i]);
    }
  }
  return visible;
}

/** Keep matches and their ancestors from the fully expanded search projection. */
export function filterNodes(nodes: TreeNode[], searchQuery: string): TreeNode[] {
  const query = searchQuery.trim().toLowerCase();
  if (!query) return nodes;
  const len = nodes.length;
  const ancestors: number[] = [];
  const included = new Uint8Array(len);
  let includedCount = 0;
  let modelsHeader = -1;
  for (let index = 0; index < len; index++) {
    const node = nodes[index];
    if (node.id === 'models-header') {
      modelsHeader = index;
      ancestors.length = 0;
      continue;
    }
    if (ancestors.length > node.depth) ancestors.length = node.depth;
    if (
      node.name.toLowerCase().includes(query)
      || (node.secondaryName !== undefined && node.secondaryName.toLowerCase().includes(query))
    ) {
      if (included[index] === 0) {
        included[index] = 1;
        includedCount++;
      }
      // Walk bottom-up and stop at the first already-marked ancestor: every
      // higher ancestor on the chain was marked when that ancestor was added.
      for (let d = ancestors.length - 1; d >= 0; d--) {
        const ancestor = ancestors[d];
        if (ancestor === undefined) continue;
        if (included[ancestor] === 1) break;
        included[ancestor] = 1;
        includedCount++;
      }
      if (modelsHeader >= 0 && included[modelsHeader] === 0) {
        included[modelsHeader] = 1;
        includedCount++;
      }
    }
    ancestors[node.depth] = index;
  }
  if (includedCount === 0) return [];
  const result = new Array<TreeNode>(includedCount);
  let out = 0;
  for (let index = 0; index < len; index++) {
    if (included[index] === 1) result[out++] = nodes[index];
  }
  return result;
}

/** Split filtered nodes into storeys and models sections (for multi-model mode). */
export function splitNodes(
  filteredNodes: TreeNode[],
  isMultiModel: boolean,
): { storeysNodes: TreeNode[]; modelsNodes: TreeNode[] } {
  if (!isMultiModel) {
    return { storeysNodes: filteredNodes, modelsNodes: [] };
  }
  const modelsHeaderIdx = filteredNodes.findIndex(n => n.id === 'models-header');
  if (modelsHeaderIdx === -1) {
    return { storeysNodes: filteredNodes, modelsNodes: [] };
  }
  return {
    storeysNodes: filteredNodes.slice(0, modelsHeaderIdx),
    modelsNodes: filteredNodes.slice(modelsHeaderIdx + 1),
  };
}
