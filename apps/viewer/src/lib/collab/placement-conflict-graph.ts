/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `O((V + E) log V)` conflict detection over the direct IFC ownership graph for
 * co-owners sharing one `IfcObjectPlacement` (#15403).
 *
 * Replaces pair enumeration (which is `O(N^3)` on a linear `IfcRelAggregates`
 * chain of `N` direct sharers) with iterative Tarjan SCC + topological
 * condensation-DAG chain verification + binary lifting:
 *   1. Ownership cycles containing >=2 changed sharers.
 *   2. Turned changed ancestor reaching any other changed sharer.
 *   3. Any direct sharer with >=2 incomparable direct-sharer ancestors (including
 *      stationary competing parents).
 */

/** Mark every changed sharer in `changedSet` involved in an ownership conflict on one shared LP. */
export function collectOwnershipConflicts(
  allDirect: ReadonlySet<number>,
  changedSet: ReadonlySet<number>,
  yawById: ReadonlyMap<number, number>,
  directOwnedChildren: (ownerId: number) => readonly number[],
  out: Set<number>,
): void {
  // 1. Build reachable directed subgraph (V, E) from `allDirect` in O(V + E).
  const nodes: number[] = [];
  const idxOf = new Map<number, number>();
  const addNode = (id: number): number => {
    const existing = idxOf.get(id);
    if (existing !== undefined) return existing;
    const idx = nodes.length;
    nodes.push(id);
    idxOf.set(id, idx);
    return idx;
  };
  for (const id of allDirect) addNode(id);

  const adj: number[][] = [];
  const rev: number[][] = [];
  let edgeCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    const children = directOwnedChildren(nodes[i]!);
    const list: number[] = [];
    for (const child of children) {
      const ci = addNode(child);
      if (ci === i) continue;
      list.push(ci);
      edgeCount++;
    }
    adj.push(list);
    rev.push([]);
  }
  if (edgeCount === 0) return;
  const n = nodes.length;
  for (let u = 0; u < n; u++) {
    for (const v of adj[u]!) rev[v]!.push(u);
  }

  // 2. Iterative Tarjan SCC (emits SCCs in reverse topological order; stack-safe for deep chains).
  const disc = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const compOf = new Int32Array(n).fill(-1);
  const tarjanStack: number[] = [];
  const comps: number[][] = [];
  let timer = 0;

  for (let start = 0; start < n; start++) {
    if (disc[start] !== -1) continue;
    const callU: number[] = [start];
    const callEdge: number[] = [0];
    disc[start] = low[start] = timer++;
    tarjanStack.push(start);
    onStack[start] = 1;

    while (callU.length > 0) {
      const top = callU.length - 1;
      const u = callU[top]!;
      const ei = callEdge[top]!;
      const neighbors = adj[u]!;
      if (ei < neighbors.length) {
        callEdge[top] = ei + 1;
        const v = neighbors[ei]!;
        if (disc[v] === -1) {
          disc[v] = low[v] = timer++;
          tarjanStack.push(v);
          onStack[v] = 1;
          callU.push(v);
          callEdge.push(0);
        } else if (onStack[v]) {
          if (disc[v] < low[u]!) low[u] = disc[v]!;
        }
      } else {
        callU.pop();
        callEdge.pop();
        if (callU.length > 0) {
          const parent = callU[callU.length - 1]!;
          if (low[u]! < low[parent]!) low[parent] = low[u]!;
        }
        if (low[u] === disc[u]) {
          const c = comps.length;
          const members: number[] = [];
          let w = -1;
          while (w !== u) {
            w = tarjanStack.pop()!;
            onStack[w] = 0;
            compOf[w] = c;
            members.push(w);
          }
          comps.push(members);
        }
      }
    }
  }

  // Condition 1: ownership cycle containing >=2 changed sharers.
  const compCount = comps.length;
  const hasDirect = new Uint8Array(compCount);
  for (let c = 0; c < compCount; c++) {
    let changedInComp = 0;
    for (const u of comps[c]!) {
      const id = nodes[u]!;
      if (allDirect.has(id)) hasDirect[c] = 1;
      if (changedSet.has(id)) changedInComp++;
    }
    if (changedInComp >= 2) {
      for (const u of comps[c]!) {
        const id = nodes[u]!;
        if (changedSet.has(id)) out.add(id);
      }
    }
  }

  // Condition 2: turned changed ancestor reaching any other changed sharer (strict O(V + E)).
  const turnedIdxs: number[] = [];
  for (const id of changedSet) {
    if ((yawById.get(id) ?? 0) !== 0) {
      const u = idxOf.get(id);
      if (u !== undefined) turnedIdxs.push(u);
    }
  }
  if (turnedIdxs.length > 0) {
    // Track up to 2 distinct turned sources reaching each vertex so self-cycles don't self-flag.
    const reachT1 = new Int32Array(n).fill(-1);
    const reachT2 = new Int32Array(n).fill(-1);
    const q: number[] = [];
    const qSrc: number[] = [];
    for (const t of turnedIdxs) {
      for (const v of adj[t]!) {
        if (reachT1[v] === -1) { reachT1[v] = t; q.push(v); qSrc.push(t); }
        else if (reachT1[v] !== t && reachT2[v] === -1) { reachT2[v] = t; q.push(v); qSrc.push(t); }
      }
    }
    for (let head = 0; head < q.length; head++) {
      const u = q[head]!, src = qSrc[head]!;
      for (const v of adj[u]!) {
        if (reachT1[v] === -1) { reachT1[v] = src; q.push(v); qSrc.push(src); }
        else if (reachT1[v] !== src && reachT2[v] === -1) { reachT2[v] = src; q.push(v); qSrc.push(src); }
      }
    }
    for (const id of changedSet) {
      const u = idxOf.get(id);
      if (u === undefined) continue;
      if ((reachT1[u] !== -1 && reachT1[u] !== u) || (reachT2[u] !== -1 && reachT2[u] !== u)) out.add(id);
    }

    const reachC1 = new Int32Array(n).fill(-1);
    const reachC2 = new Int32Array(n).fill(-1);
    const rq: number[] = [];
    const rqSrc: number[] = [];
    for (const id of changedSet) {
      const d = idxOf.get(id);
      if (d === undefined) continue;
      for (const p of rev[d]!) {
        if (reachC1[p] === -1) { reachC1[p] = d; rq.push(p); rqSrc.push(d); }
        else if (reachC1[p] !== d && reachC2[p] === -1) { reachC2[p] = d; rq.push(p); rqSrc.push(d); }
      }
    }
    for (let head = 0; head < rq.length; head++) {
      const u = rq[head]!, src = rqSrc[head]!;
      for (const p of rev[u]!) {
        if (reachC1[p] === -1) { reachC1[p] = src; rq.push(p); rqSrc.push(src); }
        else if (reachC1[p] !== src && reachC2[p] === -1) { reachC2[p] = src; rq.push(p); rqSrc.push(src); }
      }
    }
    for (const t of turnedIdxs) {
      if ((reachC1[t] !== -1 && reachC1[t] !== t) || (reachC2[t] !== -1 && reachC2[t] !== t)) out.add(nodes[t]!);
    }
  }

  // Condition 3: competing incomparable direct-sharer ancestors via condensation DAG + binary lifting.
  const dagIn: number[][] = Array.from({ length: compCount }, () => []);
  const seenIn = new Int32Array(compCount).fill(-1);
  for (let c = 0; c < compCount; c++) {
    for (const u of comps[c]!) {
      for (const p of rev[u]!) {
        const pc = compOf[p]!;
        if (pc !== c && seenIn[pc] !== c) {
          seenIn[pc] = c;
          dagIn[c]!.push(pc);
        }
      }
    }
  }

  const topS = new Int32Array(compCount).fill(-1);
  const ambig = new Uint8Array(compCount);
  const depthS = new Int32Array(compCount);
  const up: number[][] = Array.from({ length: compCount }, () => []);

  const isAncestorS = (lo: number, hi: number): boolean => {
    if (lo === hi) return true;
    let diff = depthS[hi]! - depthS[lo]!;
    if (diff <= 0) return false;
    let cur = hi;
    for (let bit = 0; diff > 0 && cur !== -1; bit++, diff >>= 1) {
      if (diff & 1) cur = up[cur]![bit] ?? -1;
    }
    return cur === lo;
  };

  // Tarjan emits SCCs in reverse topological order, so iterating compCount-1 down to 0 is topological order.
  for (let c = compCount - 1; c >= 0; c--) {
    let best = -1;
    let isAmbig = false;
    for (const pc of dagIn[c]!) {
      if (ambig[pc]) { isAmbig = true; break; }
      const cand = hasDirect[pc] ? pc : topS[pc]!;
      if (cand === -1) continue;
      if (best === -1) {
        best = cand;
      } else if (cand !== best) {
        if (isAncestorS(cand, best)) continue;
        if (isAncestorS(best, cand)) best = cand;
        else { isAmbig = true; break; }
      }
    }
    if (isAmbig) {
      ambig[c] = 1;
      continue;
    }
    topS[c] = best;
    if (hasDirect[c]) {
      depthS[c] = best === -1 ? 0 : depthS[best]! + 1;
      if (best !== -1) {
        const row = up[c]!;
        row.push(best);
        for (let k = 1; k <= 30; k++) {
          const prev = row[k - 1]!;
          const next = up[prev]![k - 1];
          if (next === undefined) break;
          row.push(next);
        }
      }
    }
  }

  // Reverse BFS from every direct sharer with competing ancestors marks all changed ancestors in O(V + E).
  const revSeen = new Uint8Array(n);
  const ambigQueue: number[] = [];
  for (const id of allDirect) {
    const u = idxOf.get(id);
    if (u === undefined || !ambig[compOf[u]!]) continue;
    if (changedSet.has(id)) out.add(id);
    for (const p of rev[u]!) {
      if (!revSeen[p]) { revSeen[p] = 1; ambigQueue.push(p); }
    }
  }
  for (let head = 0; head < ambigQueue.length; head++) {
    const u = ambigQueue[head]!;
    const id = nodes[u]!;
    if (changedSet.has(id)) out.add(id);
    for (const p of rev[u]!) {
      if (!revSeen[p]) { revSeen[p] = 1; ambigQueue.push(p); }
    }
  }
}
