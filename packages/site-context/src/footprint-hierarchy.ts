/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Iterative, cycle-safe O(V + E) parent-child hierarchy resolution for opt-in
 * footprint massing. Uses incremental parent propagation across fallback waves
 * so cumulative work stays O(V + E) even on deep all-refused chains, independent
 * of input feature order.
 */

export interface HierarchyNode {
  featureIndex: number;
  featureId: string;
  selectedChildren: string[];
  hasRequests: boolean;
}

export interface FootprintHierarchy {
  readonly deferrableParents: ReadonlySet<string>;
  /** Settle primary-batch leaves/non-deferred parents and return Wave 1 fallback parent IDs. */
  settleInitial(extrudedIds: ReadonlyMap<string, unknown>): string[];
  /** Settle a completed fallback wave and return the next wave's ready parent IDs. */
  settleWave(attemptedIds: readonly string[], extrudedIds: ReadonlyMap<string, unknown>): string[];
  /** Return every feature ID whose mesh must be suppressed (replaced ancestors + descendants of extruded ancestors). */
  collectSuppressed(extrudedIds: ReadonlyMap<string, unknown>): Set<string>;
}

export function createFootprintHierarchy(plans: ReadonlyMap<string, HierarchyNode>): FootprintHierarchy {
  const childCount = new Map<string, number>();
  const remaining = new Map<string, number>();
  const parentsOf = new Map<string, string[]>();
  const queue: string[] = [];

  for (const plan of plans.values()) {
    const uniqueChildren = new Set<string>();
    for (const childId of plan.selectedChildren) {
      if (plans.has(childId)) uniqueChildren.add(childId);
    }
    childCount.set(plan.featureId, uniqueChildren.size);
    remaining.set(plan.featureId, uniqueChildren.size);
    if (uniqueChildren.size === 0) queue.push(plan.featureId);
    for (const childId of uniqueChildren) {
      let list = parentsOf.get(childId);
      if (!list) { list = []; parentsOf.set(childId, list); }
      list.push(plan.featureId);
    }
  }

  // Kahn's topological sort yields an acyclic bottom-up order in O(V + E).
  const bottomUpOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    bottomUpOrder.push(id);
    const parents = parentsOf.get(id);
    if (!parents) continue;
    for (const parentId of parents) {
      const next = (remaining.get(parentId) ?? 0) - 1;
      remaining.set(parentId, next);
      if (next === 0) queue.push(parentId);
    }
  }

  const inOrder = new Set(bottomUpOrder);
  const provides = new Set<string>();
  const deferrableParents = new Set<string>();
  for (const id of bottomUpOrder) {
    const plan = plans.get(id)!;
    if (childCount.get(id) === 0) {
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

  // Incremental propagation state: every node settles at most once and every edge
  // in the acyclic subgraph is traversed at most once across all waves combined.
  const unresolvedChildren = new Map<string, number>();
  const coveredChildren = new Map<string, number>();
  for (const id of bottomUpOrder) {
    unresolvedChildren.set(id, childCount.get(id) ?? 0);
    coveredChildren.set(id, 0);
  }
  const settled = new Set<string>();
  const replacedByDescendants = new Set<string>();

  const propagate = (seeds: Array<{ id: string; covered: boolean }>): string[] => {
    const nextReady: string[] = [];
    for (let head = 0; head < seeds.length; head++) {
      const { id, covered } = seeds[head];
      const parents = parentsOf.get(id);
      if (!parents) continue;
      for (const parentId of parents) {
        if (!inOrder.has(parentId) || settled.has(parentId)) continue;
        const left = (unresolvedChildren.get(parentId) ?? 0) - 1;
        unresolvedChildren.set(parentId, left);
        if (covered) coveredChildren.set(parentId, (coveredChildren.get(parentId) ?? 0) + 1);
        if (left !== 0) continue;
        const total = childCount.get(parentId) ?? 0;
        const okCount = coveredChildren.get(parentId) ?? 0;
        if (okCount === total) {
          replacedByDescendants.add(parentId);
          settled.add(parentId);
          seeds.push({ id: parentId, covered: true });
        } else if (plans.get(parentId)!.hasRequests) {
          nextReady.push(parentId);
        } else {
          settled.add(parentId);
          seeds.push({ id: parentId, covered: false });
        }
      }
    }
    return nextReady;
  };

  const settleInitial = (extrudedIds: ReadonlyMap<string, unknown>): string[] => {
    const seeds: Array<{ id: string; covered: boolean }> = [];
    for (const id of bottomUpOrder) {
      if (deferrableParents.has(id)) continue;
      settled.add(id);
      seeds.push({ id, covered: extrudedIds.has(id) });
    }
    return propagate(seeds);
  };

  const settleWave = (attemptedIds: readonly string[], extrudedIds: ReadonlyMap<string, unknown>): string[] => {
    const seeds: Array<{ id: string; covered: boolean }> = [];
    for (const id of attemptedIds) {
      if (settled.has(id)) continue;
      settled.add(id);
      seeds.push({ id, covered: extrudedIds.has(id) });
    }
    return propagate(seeds);
  };

  const collectSuppressed = (extrudedIds: ReadonlyMap<string, unknown>): Set<string> => {
    const suppressed = new Set<string>(replacedByDescendants);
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
  };

  return { deferrableParents, settleInitial, settleWave, collectSuppressed };
}
