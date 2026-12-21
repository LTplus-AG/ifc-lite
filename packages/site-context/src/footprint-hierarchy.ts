/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Iterative, cycle-safe O(V + E) parent-child hierarchy resolution for opt-in
 * footprint massing. Resolves replacement bottom-up independent of feature order
 * and suppresses every extruded descendant beneath any extruded ancestor.
 */

export interface HierarchyNode {
  featureIndex: number;
  featureId: string;
  selectedChildren: string[];
  hasRequests: boolean;
}

/**
 * Compute an iterative, cycle-safe bottom-up topological order over the acyclic
 * subgraph of selected parent-child footprints (O(V + E), input-order independent).
 */
export function buildBottomUpHierarchy(plans: ReadonlyMap<string, HierarchyNode>): {
  bottomUpOrder: string[];
  deferrableParents: Set<string>;
} {
  const remainingChildren = new Map<string, number>();
  const parentsOf = new Map<string, string[]>();
  const queue: string[] = [];
  for (const plan of plans.values()) {
    const uniqueChildren = new Set<string>();
    for (const childId of plan.selectedChildren) {
      if (plans.has(childId)) uniqueChildren.add(childId);
    }
    remainingChildren.set(plan.featureId, uniqueChildren.size);
    if (uniqueChildren.size === 0) queue.push(plan.featureId);
    for (const childId of uniqueChildren) {
      let list = parentsOf.get(childId);
      if (!list) { list = []; parentsOf.set(childId, list); }
      list.push(plan.featureId);
    }
  }
  const bottomUpOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    bottomUpOrder.push(id);
    const parents = parentsOf.get(id);
    if (!parents) continue;
    for (const parentId of parents) {
      const next = (remainingChildren.get(parentId) ?? 0) - 1;
      remainingChildren.set(parentId, next);
      if (next === 0) queue.push(parentId);
    }
  }
  const provides = new Set<string>();
  const deferrableParents = new Set<string>();
  for (const id of bottomUpOrder) {
    const plan = plans.get(id)!;
    if (plan.selectedChildren.length === 0) {
      if (plan.hasRequests) provides.add(id);
      continue;
    }
    if (plan.selectedChildren.every(childId => provides.has(childId))) {
      provides.add(id);
      deferrableParents.add(id);
    } else if (plan.hasRequests) {
      provides.add(id);
    }
  }
  return { bottomUpOrder, deferrableParents };
}

/** Propagate descendant replacement bottom-up in one O(V + E) pass. */
export function propagateReplacedParents(
  bottomUpOrder: readonly string[],
  plans: ReadonlyMap<string, HierarchyNode>,
  extrudedIds: ReadonlyMap<string, unknown>,
  replacedByDescendants: Set<string>,
): void {
  for (const id of bottomUpOrder) {
    if (replacedByDescendants.has(id) || extrudedIds.has(id)) continue;
    const plan = plans.get(id)!;
    if (plan.selectedChildren.length === 0) continue;
    if (plan.selectedChildren.every(childId => extrudedIds.has(childId) || replacedByDescendants.has(childId))) {
      replacedByDescendants.add(id);
    }
  }
}

/** Select the lowest wave of deferred parents whose uncovered children have all settled. */
export function selectReadyFallbackParents(
  bottomUpOrder: readonly string[],
  plans: ReadonlyMap<string, HierarchyNode>,
  extrudedIds: ReadonlyMap<string, unknown>,
  replacedByDescendants: ReadonlySet<string>,
  attemptedIndices: ReadonlyMap<number, unknown>,
): string[] {
  const hasPending = new Set<string>();
  const ready: string[] = [];
  for (const id of bottomUpOrder) {
    if (extrudedIds.has(id) || replacedByDescendants.has(id)) continue;
    const plan = plans.get(id)!;
    if (plan.selectedChildren.some(childId => hasPending.has(childId))) {
      hasPending.add(id);
      continue;
    }
    if (plan.selectedChildren.length > 0 && plan.hasRequests && !attemptedIndices.has(plan.featureIndex)) {
      ready.push(id);
      hasPending.add(id);
    }
  }
  return ready;
}

/** Suppress replaced ancestors and all extruded descendants beneath any extruded ancestor. */
export function collectSuppressedFeatures(
  bottomUpOrder: readonly string[],
  plans: ReadonlyMap<string, HierarchyNode>,
  extrudedIds: ReadonlyMap<string, unknown>,
  replacedByDescendants: ReadonlySet<string>,
): Set<string> {
  const suppressed = new Set<string>(replacedByDescendants);
  const inOrder = new Set(bottomUpOrder);
  const underExtrudedAncestor = new Set<string>();
  for (const id of extrudedIds.keys()) {
    if (inOrder.has(id) || suppressed.has(id)) continue;
    const plan = plans.get(id);
    if (!plan) continue;
    for (const childId of plan.selectedChildren) {
      if (inOrder.has(childId)) underExtrudedAncestor.add(childId);
    }
  }
  for (let i = bottomUpOrder.length - 1; i >= 0; i--) {
    const id = bottomUpOrder[i];
    const coveredByAncestor = underExtrudedAncestor.has(id);
    if (coveredByAncestor && extrudedIds.has(id)) suppressed.add(id);
    if (!coveredByAncestor && (suppressed.has(id) || !extrudedIds.has(id))) continue;
    for (const childId of plans.get(id)!.selectedChildren) underExtrudedAncestor.add(childId);
  }
  return suppressed;
}
