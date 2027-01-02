/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial containment and decomposition tie-break resolver for `QueryReader`.
 *
 * Follows canonical parents matching `computeCanonicalParent` and
 * `computeReachableSpatialNodes` (`@ifc-lite/parser`):
 *  1. Aggregation/nesting (`IfcRelAggregates` / `IfcRelNests`) always wins over
 *     containment, choosing the first-declared parent that does not close a
 *     decomposition cycle (via iterative Tarjan SCC).
 *  2. Containment (`IfcRelContainedInSpatialStructure`) promotes a spatial
 *     structure (other than `IfcProject`) only when it has no decomposition
 *     parent.
 *
 * Memoizes canonical parents and project reachability in O(n) time and O(n)
 * memory per mutation revision (never caching per-candidate ancestor sets).
 */

import { IfcTypeEnum, IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import type { BimBackend, EntityData, EntityRef } from '../types.js';

const QUERY_REVISION_SYMBOL = Symbol.for('ifc-lite.query.mutationRevision');
const QUERY_READ_SCOPE_SYMBOL = Symbol.for('ifc-lite.query.readScope');

interface ReachState {
  reachesProject: boolean;
  /** Hops up to `root` (0 for a tree root or any node on a directed cycle). */
  depth: number;
  /** Terminal sink key or cycle identifier for O(1) disjoint-component checks. */
  component: string;
  /** Tree root key, or cycle entry vertex key for a tree feeding into a cycle. */
  root: string;
  /** True iff this vertex lies on the directed cycle of its component. */
  onCycle: boolean;
}

interface SpatialReachCache {
  revision: number;
  rootProjectByModel: Map<string, string | null>;
  decompLoop: Map<string, string>;
  decompOrder: Map<string, number>;
  decompLow: Map<string, number>;
  decompOpen: string[];
  canonicalParent: Map<string, EntityRef | null>;
  reach: Map<string, ReachState>;
  lift: Map<string, string[]>;
  containedIn: Map<string, EntityRef | null>;
  decomposedBy: Map<string, EntityRef | null>;
}

function refKey(ref: EntityRef): string {
  return `${ref.modelId}:${ref.expressId}`;
}

function createCache(revision: number): SpatialReachCache {
  return {
    revision,
    rootProjectByModel: new Map(),
    decompLoop: new Map(),
    decompOrder: new Map(),
    decompLow: new Map(),
    decompOpen: [],
    canonicalParent: new Map(),
    reach: new Map(),
    lift: new Map(),
    containedIn: new Map(),
    decomposedBy: new Map(),
  };
}

export class SpatialReachResolver {
  private reachCache: SpatialReachCache | null = null;

  constructor(
    private readonly query: BimBackend['query'],
    private readonly decompositionParents: (ref: EntityRef) => EntityRef[],
  ) {}

  private getReachCache(): { cache: SpatialReachCache; persistent: boolean } {
    const revFn: unknown = Reflect.get(this.query, QUERY_REVISION_SYMBOL);
    if (typeof revFn === 'function') {
      const revision = Number(revFn());
      if (Number.isFinite(revision)) {
        if (this.reachCache?.revision === revision) {
          return { cache: this.reachCache, persistent: true };
        }
        this.reachCache = createCache(revision);
        return { cache: this.reachCache, persistent: true };
      }
      this.reachCache = null;
    }
    return { cache: createCache(-1), persistent: false };
  }

  private rootProjectKey(modelId: string, cache: SpatialReachCache): string | null {
    if (cache.rootProjectByModel.has(modelId)) {
      return cache.rootProjectByModel.get(modelId) ?? null;
    }
    const projects = typeof this.query.entities === 'function'
      ? this.query.entities({ modelId, types: ['IfcProject'], limit: 1 })
      : [];
    const rootKey = projects.length > 0 ? refKey(projects[0].ref) : null;
    cache.rootProjectByModel.set(modelId, rootKey);
    return rootKey;
  }

  private isRootProject(ref: EntityRef, key: string, rootKey: string | null): boolean {
    if (rootKey !== null) return key === rootKey;
    const data = this.query.entityData(ref);
    return data !== null && IfcTypeEnumFromString(data.type) === IfcTypeEnum.IfcProject;
  }

  /** Iterative Tarjan SCC id in the inverse decomposition graph (O(V+E) total). */
  private decompLoopOf(start: EntityRef, cache: SpatialReachCache): string {
    const startKey = refKey(start);
    const existing = cache.decompLoop.get(startKey);
    if (existing !== undefined) return existing;

    const visit = (ref: EntityRef) => {
      const key = refKey(ref);
      const pos = cache.decompOrder.size;
      cache.decompOrder.set(key, pos);
      cache.decompLow.set(key, pos);
      cache.decompOpen.push(key);
      return { key, parents: this.decompositionParents(ref), next: 0 };
    };

    const path = cache.decompOrder.has(startKey) ? [] : [visit(start)];
    while (path.length > 0) {
      const step = path[path.length - 1]!;
      if (step.next < step.parents.length) {
        const parent = step.parents[step.next++]!;
        const parentKey = refKey(parent);
        if (!cache.decompOrder.has(parentKey)) {
          path.push(visit(parent));
        } else if (!cache.decompLoop.has(parentKey)) {
          cache.decompLow.set(step.key, Math.min(cache.decompLow.get(step.key)!, cache.decompOrder.get(parentKey)!));
        }
        continue;
      }
      path.pop();
      if (path.length > 0) {
        const caller = path[path.length - 1]!;
        cache.decompLow.set(caller.key, Math.min(cache.decompLow.get(caller.key)!, cache.decompLow.get(step.key)!));
      }
      if (cache.decompLow.get(step.key) !== cache.decompOrder.get(step.key)) continue;
      for (;;) {
        const popped = cache.decompOpen.pop()!;
        cache.decompLoop.set(popped, step.key);
        if (popped === step.key) break;
      }
    }
    return cache.decompLoop.get(startKey)!;
  }

  /** Canonical parent matching `computeCanonicalParent` in `@ifc-lite/parser`. */
  private canonicalParentOf(node: EntityRef, cache: SpatialReachCache): EntityRef | null {
    const key = refKey(node);
    if (cache.canonicalParent.has(key)) {
      return cache.canonicalParent.get(key) ?? null;
    }

    // Pass 1: aggregation/nesting always wins over containment.
    const decomp = this.decompositionParents(node);
    if (decomp.length > 0) {
      let chosen: EntityRef | null;
      if (decomp.length === 1) {
        chosen = this.query.entityData(decomp[0]!) !== null ? decomp[0]! : null;
      } else {
        const nodeLoop = this.decompLoopOf(node, cache);
        const nonCyclic = decomp.find(
          (parent) => this.query.entityData(parent) !== null && this.decompLoopOf(parent, cache) !== nodeLoop,
        );
        chosen = nonCyclic ?? decomp.find((parent) => this.query.entityData(parent) !== null) ?? null;
      }
      cache.canonicalParent.set(key, chosen);
      return chosen;
    }

    // Pass 2: promotion-by-containment only for unclaimed spatial structures != IfcProject.
    const data = this.query.entityData(node);
    if (data) {
      const typeEnum = IfcTypeEnumFromString(data.type);
      if (isSpatialStructureType(typeEnum) && typeEnum !== IfcTypeEnum.IfcProject) {
        const containers = this.query.related(node, 'IfcRelContainedInSpatialStructure', 'inverse');
        const container = containers.find((ref) => this.query.entityData(ref) !== null) ?? null;
        cache.canonicalParent.set(key, container);
        return container;
      }
    }

    cache.canonicalParent.set(key, null);
    return null;
  }

  /** O(n) memoized canonical-parent reachability to the model's first `IfcProject`. */
  private reachStateOf(start: EntityRef, cache: SpatialReachCache): ReachState {
    const startKey = refKey(start);
    const existing = cache.reach.get(startKey);
    if (existing) return existing;

    const rootKey = this.rootProjectKey(start.modelId, cache);
    const trail: string[] = [];
    const trailIndex = new Map<string, number>();

    let cur: EntityRef | null = start;
    let terminal: ReachState | null = null;
    let cycleStart = -1;

    while (cur !== null) {
      const key = refKey(cur);
      const memo = cache.reach.get(key);
      if (memo) {
        terminal = memo;
        break;
      }
      const seenAt = trailIndex.get(key);
      if (seenAt !== undefined) {
        cycleStart = seenAt;
        break;
      }
      if (this.isRootProject(cur, key, rootKey)) {
        const rootState: ReachState = { reachesProject: true, depth: 0, component: key, root: key, onCycle: false };
        cache.reach.set(key, rootState);
        terminal = rootState;
        break;
      }

      trailIndex.set(key, trail.length);
      trail.push(key);
      cur = this.canonicalParentOf(cur, cache);
    }

    if (cycleStart >= 0) {
      const entryKey = trail[cycleStart]!;
      const cycleId = `cycle:${entryKey}`;
      for (let i = cycleStart; i < trail.length; i++) {
        const cycleNode = trail[i]!;
        cache.reach.set(cycleNode, { reachesProject: false, depth: 0, component: cycleId, root: cycleNode, onCycle: true });
      }
      for (let i = cycleStart - 1; i >= 0; i--) {
        cache.reach.set(trail[i]!, { reachesProject: false, depth: cycleStart - i, component: cycleId, root: entryKey, onCycle: false });
      }
    } else if (terminal !== null) {
      let d = terminal.depth;
      for (let i = trail.length - 1; i >= 0; i--) {
        cache.reach.set(trail[i]!, { reachesProject: terminal.reachesProject, depth: ++d, component: terminal.component, root: terminal.root, onCycle: false });
      }
    } else {
      const sinkKey = trail[trail.length - 1]!;
      for (let i = trail.length - 1; i >= 0; i--) {
        cache.reach.set(trail[i]!, { reachesProject: false, depth: trail.length - 1 - i, component: sinkKey, root: sinkKey, onCycle: false });
      }
    }

    return cache.reach.get(startKey)!;
  }

  /** Iterative lazy binary-lifting table lookup for tree ancestor queries. */
  private jumpAncestor(startKey: string, bit: number, cache: SpatialReachCache): string | null {
    const stack: Array<{ key: string; level: number }> = [{ key: startKey, level: bit }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      let row = cache.lift.get(top.key);
      if (row && top.level < row.length) { stack.pop(); continue; }
      if (!row) {
        const state = cache.reach.get(top.key);
        const parent = state && !state.onCycle && state.depth > 0 ? cache.canonicalParent.get(top.key) : null;
        row = parent ? [refKey(parent)] : [];
        cache.lift.set(top.key, row);
        if (top.level === 0 || row.length === 0) { stack.pop(); continue; }
      }
      const nextLevel = row.length;
      const prev = row[nextLevel - 1];
      if (!prev) { stack.pop(); continue; }
      const prevRow = cache.lift.get(prev);
      if (!prevRow || nextLevel - 1 >= prevRow.length) {
        const prevState = cache.reach.get(prev);
        if (!prevState || prevState.onCycle || prevState.depth < (1 << (nextLevel - 1))) { stack.pop(); continue; }
        stack.push({ key: prev, level: nextLevel - 1 });
        continue;
      }
      const jumped = prevRow[nextLevel - 1];
      if (!jumped) { stack.pop(); continue; }
      row.push(jumped);
      if (top.level < row.length) stack.pop();
    }
    return cache.lift.get(startKey)?.[bit] ?? null;
  }

  private liftAncestor(startKey: string, steps: number, cache: SpatialReachCache): string | null {
    let cur: string | null = startKey;
    for (let rem = steps, bit = 0; rem > 0 && cur !== null; rem >>>= 1, bit++) {
      if ((rem & 1) !== 0) cur = this.jumpAncestor(cur, bit, cache);
    }
    return cur;
  }

  private closesCycle(
    origin: EntityRef,
    candidate: EntityRef,
    kind: 'containedIn' | 'decomposedBy',
    cache: SpatialReachCache,
  ): boolean {
    const originKey = refKey(origin);
    const candidateKey = refKey(candidate);
    if (candidateKey === originKey) return true;

    if (kind === 'decomposedBy' && this.decompLoopOf(candidate, cache) === this.decompLoopOf(origin, cache)) {
      return true;
    }

    const candState = this.reachStateOf(candidate, cache);
    const originState = this.reachStateOf(origin, cache);
    if (candState.component !== originState.component) return false;
    if (originState.onCycle) return true;
    if (candState.onCycle || candState.root !== originState.root) return false;
    if (candState.depth <= originState.depth) return false;
    if (originState.depth === 0) return true;

    return this.liftAncestor(candidateKey, candState.depth - originState.depth, cache) === originKey;
  }

  /**
   * Pick the preferred parent among `refs` for `origin`:
   * 1. First non-cyclic candidate whose canonical parent chain reaches the model's first `IfcProject`.
   * 2. Else first non-cyclic valid candidate.
   * 3. Else first valid candidate (never turns a present answer into `null`).
   */
  pickPreferredRef(
    origin: EntityRef,
    refs: EntityRef[],
    kind: 'containedIn' | 'decomposedBy',
  ): EntityData | null {
    if (refs.length === 0) return null;
    if (refs.length === 1) return this.query.entityData(refs[0]);
    const scope: unknown = Reflect.get(this.query, QUERY_READ_SCOPE_SYMBOL);
    return typeof scope === 'function'
      ? (scope as <T>(run: () => T) => T)(() => this.pickPreferredRefInScope(origin, refs, kind))
      : this.pickPreferredRefInScope(origin, refs, kind);
  }

  private pickPreferredRefInScope(
    origin: EntityRef,
    refs: EntityRef[],
    kind: 'containedIn' | 'decomposedBy',
  ): EntityData | null {

    const { cache, persistent } = this.getReachCache();
    const originKey = refKey(origin);
    const resultCache = kind === 'containedIn' ? cache.containedIn : cache.decomposedBy;
    if (persistent && resultCache.has(originKey)) {
      const cachedRef = resultCache.get(originKey);
      return cachedRef ? this.query.entityData(cachedRef) : null;
    }

    let firstValid: EntityData | null = null;
    let firstNonCyclic: EntityData | null = null;
    let winner: EntityData | null = null;

    for (const candidate of refs) {
      const data = this.query.entityData(candidate);
      if (!data) continue;
      if (firstValid === null) firstValid = data;

      if (this.closesCycle(origin, candidate, kind, cache)) continue;

      if (firstNonCyclic === null) firstNonCyclic = data;
      if (this.reachStateOf(candidate, cache).reachesProject) {
        winner = data;
        break;
      }
    }

    const chosen = winner ?? firstNonCyclic ?? firstValid;
    if (persistent) resultCache.set(originKey, chosen?.ref ?? null);
    return chosen;
  }
}
