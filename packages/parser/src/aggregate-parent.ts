/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which of the parents that aggregate a child is its one parent, for the parsed
 * tree (`computeCanonicalParent`), an edited session and the exports alike
 * (`effectiveSpatialEdges`), so they cannot answer differently (#14614).
 *
 * The first declared one that closes no cycle back through the child, else the
 * first. `rejected` lists the parents skipped before it. The answers share one
 * walk up the aggregations, so asking about every child stays linear.
 */
export function aggregateParentChooser(
  parentsOf: (id: number) => readonly number[],
): (childId: number) => { parent: number | undefined; rejected: number[] } {
  const loopOf = aggregationLoops(parentsOf);
  return (childId) => {
    const parents = parentsOf(childId);
    if (parents.length < 2) return { parent: parents[0], rejected: [] };
    const at = parents.findIndex((parent) => loopOf(parent) !== loopOf(childId));
    return at < 0 ? { parent: parents[0], rejected: [] } : { parent: parents[at], rejected: parents.slice(0, at) };
  };
}

/**
 * Names the aggregation loop a node is on: two nodes get the same answer only
 * when each is above the other, so a parent on its child's loop is one that
 * closes a cycle. Tarjan's strongly connected components without recursion; a
 * node is walked once however many are asked about.
 */
function aggregationLoops(parentsOf: (id: number) => readonly number[]): (id: number) => number {
  const loop = new Map<number, number>();
  const order = new Map<number, number>();
  /** The earliest-visited node known to be on the same loop, as its visit number. */
  const low = new Map<number, number>();
  const open: number[] = [];
  const visit = (id: number) => {
    order.set(id, order.size);
    low.set(id, order.get(id)!);
    open.push(id);
    return { id, parents: parentsOf(id), next: 0 };
  };
  const reachesBackTo = (id: number, position: number) => low.set(id, Math.min(low.get(id)!, position));
  return (start) => {
    const path = order.has(start) ? [] : [visit(start)];
    while (path.length > 0) {
      const step = path[path.length - 1];
      if (step.next < step.parents.length) {
        const parent = step.parents[step.next++];
        if (!order.has(parent)) path.push(visit(parent));
        else if (!loop.has(parent)) reachesBackTo(step.id, order.get(parent)!);
        continue;
      }
      path.pop();
      if (path.length > 0) reachesBackTo(path[path.length - 1].id, low.get(step.id)!);
      if (low.get(step.id) !== order.get(step.id)) continue;
      for (let id = -1; id !== step.id;) {
        id = open.pop()!;
        loop.set(id, step.id);
      }
    }
    return loop.get(start)!;
  };
}
