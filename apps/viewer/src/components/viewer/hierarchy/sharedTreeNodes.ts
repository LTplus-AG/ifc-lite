/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ObjectCountSummary } from './objectCountSummary';
import type { TreeNode } from './types';

/** JSON.stringify serializes every non-finite number (NaN, ±Infinity) as null. */
function jsonNumberEqual(a: number, b: number): boolean {
  return a === b || (!Number.isFinite(a) && !Number.isFinite(b));
}

function optionalNumberEqual(a: number | undefined, b: number | undefined): boolean {
  if (a === b) return true;
  return a !== undefined && b !== undefined && !Number.isFinite(a) && !Number.isFinite(b);
}

function stringArraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function numberArraysEqual(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!jsonNumberEqual(a[i], b[i])) return false;
  }
  return true;
}

function countSummaryEqual(
  a: ObjectCountSummary | undefined,
  b: ObjectCountSummary | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    !jsonNumberEqual(a.counted, b.counted)
    || !jsonNumberEqual(a.rows, b.rows)
    || !jsonNumberEqual(a.withoutGeometry, b.withoutGeometry)
    || !jsonNumberEqual(a.spacesNotCounted, b.spacesNotCounted)
    || a.geometryKnown !== b.geometryKnown
    || a.typeCounts.length !== b.typeCounts.length
  ) {
    return false;
  }
  for (let i = 0; i < a.typeCounts.length; i++) {
    const ta = a.typeCounts[i];
    const tb = b.typeCounts[i];
    if (ta[0] !== tb[0] || !jsonNumberEqual(ta[1], tb[1])) return false;
  }
  return true;
}

function treeNodesEqual(a: TreeNode, b: TreeNode): boolean {
  if (a === b) return true;
  return (
    a.id === b.id
    && a.isExpanded === b.isExpanded
    && jsonNumberEqual(a.depth, b.depth)
    && a.name === b.name
    && a.type === b.type
    && a.hasChildren === b.hasChildren
    && a.isVisible === b.isVisible
    && a.secondaryName === b.secondaryName
    && a.ifcType === b.ifcType
    && a.modelId === b.modelId
    && optionalNumberEqual(a.entityExpressId, b.entityExpressId)
    && optionalNumberEqual(a.elementCount, b.elementCount)
    && optionalNumberEqual(a._idOffset, b._idOffset)
    && a.noGeometry === b.noGeometry
    && a.followsSelection === b.followsSelection
    && optionalNumberEqual(a.storeyDisplayElevation, b.storeyDisplayElevation)
    && numberArraysEqual(a.expressIds, b.expressIds)
    && numberArraysEqual(a.globalIds, b.globalIds)
    && stringArraysEqual(a.modelIds, b.modelIds)
    && numberArraysEqual(a.memberGlobalIds, b.memberGlobalIds)
    && stringArraysEqual(a.memberModelIds, b.memberModelIds)
    && numberArraysEqual(a.assemblyChildGlobalIds, b.assemblyChildGlobalIds)
    && countSummaryEqual(a.countSummary, b.countSummary)
  );
}

/**
 * Keep the previous object for every row whose data did not change, and the
 * previous array when no row did (#10535). Tree builders and the expansion
 * projection return fresh objects, so without this an edit that leaves the
 * tree as it was still re-renders every visible row.
 */
export function shareUnchangedNodes(
  previous: TreeNode[],
  next: TreeNode[],
): TreeNode[] {
  if (previous === next) return next;
  if (previous.length === 0) return next.length === 0 ? previous : next;
  const byId = new Map<string, TreeNode>();
  for (let i = 0; i < previous.length; i++) {
    byId.set(previous[i].id, previous[i]);
  }
  let unchanged = previous.length === next.length;
  const shared = new Array<TreeNode>(next.length);
  for (let i = 0; i < next.length; i++) {
    const node = next[i];
    const prior = byId.get(node.id);
    const kept = prior && treeNodesEqual(prior, node) ? prior : node;
    if (kept !== previous[i]) unchanged = false;
    shared[i] = kept;
  }
  return unchanged ? previous : shared;
}
