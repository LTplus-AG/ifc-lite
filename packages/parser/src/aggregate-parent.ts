/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which of the parents that aggregate a child is its one parent, for the parsed
 * tree (`computeCanonicalParent`), an edited session and the exports alike
 * (`effectiveSpatialEdges`), so they cannot answer differently (#14614).
 *
 * The first declared one that closes no cycle back through the child, else the
 * first. `rejected` lists the parents skipped before it, and `others` those after
 * it that close no cycle either. The answers share one walk up the aggregations,
 * so asking about every child stays linear. The Rust data model decides by the
 * same rule (`aggregate_parent.rs`).
 */
export function aggregateParentChooser(
  parentsOf: (id: number) => readonly number[],
): (childId: number) => { parent: number | undefined; rejected: number[]; others: number[] } {
  const loopOf = aggregationLoops(parentsOf);
  const chosen = new Map<number, { parent: number | undefined; rejected: number[]; others: number[] }>();
  return (childId) => {
    const cached = chosen.get(childId);
    if (cached) return cached;
    const parents = parentsOf(childId);
    let result: { parent: number | undefined; rejected: number[]; others: number[] };
    if (parents.length < 2) {
      result = { parent: parents[0], rejected: [], others: [] };
    } else {
      const outside = (parent: number) => loopOf(parent) !== loopOf(childId);
      const at = parents.findIndex(outside);
      result = at < 0
        ? { parent: parents[0], rejected: [], others: [] }
        : { parent: parents[at], rejected: parents.slice(0, at), others: parents.slice(at + 1).filter(outside) };
    }
    chosen.set(childId, result);
    return result;
  };
}

/**
 * The storey of an element: the one `held` names for it, else that of the first
 * of its wholes that is on one. `wholesOf` gives its own whole first, then the
 * `others` of `aggregateParentChooser`, in declared order. That order leads out
 * of every loop with an exit, so one visit answers for a node however many ask.
 */
export function storeyThroughWholes(
  held: (id: number) => number | undefined,
  wholesOf: (id: number) => readonly number[],
): (id: number) => number | undefined {
  const known = new Map<number, number | undefined>();
  const enter = (id: number) => {
    known.set(id, held(id));
    return { id, wholes: known.get(id) === undefined ? wholesOf(id) : [], next: 0 };
  };
  return (start) => {
    const path = known.has(start) ? [] : [enter(start)];
    while (path.length > 0) {
      const step = path[path.length - 1];
      if (step.next > 0) known.set(step.id, known.get(step.wholes[step.next - 1]));
      if (known.get(step.id) !== undefined || step.next === step.wholes.length) {
        path.pop();
        continue;
      }
      const whole = step.wholes[step.next++];
      if (!known.has(whole)) path.push(enter(whole));
    }
    return known.get(start);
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
