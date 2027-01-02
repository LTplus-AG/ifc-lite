/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial containment and decomposition tie-break resolver for `QueryReader`.
 *
 * Prefers the first non-cyclic candidate reachable from the model's first
 * `IfcProject` (matching `SpatialHierarchyBuilder` and `computeCanonicalParent`),
 * rejects aggregation/containment back-edges that close a cycle through the
 * origin entity, and caches upward reachability per mutation revision when the
 * backend exposes a live revision token.
 */

import type { BimBackend, EntityData, EntityRef } from '../types.js';

const QUERY_REVISION_SYMBOL = Symbol.for('ifc-lite.query.mutationRevision');

interface UpwardReach {
  nodes: Set<string>;
  reachesProject: boolean;
}

interface SpatialReachCache {
  revision: number;
  rootProjectByModel: Map<string, string | null>;
  upward: Map<string, UpwardReach>;
  containedIn: Map<string, EntityRef | null>;
  decomposedBy: Map<string, EntityRef | null>;
}

function refKey(ref: EntityRef): string {
  return `${ref.modelId}:${ref.expressId}`;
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
      if (this.reachCache?.revision === revision) {
        return { cache: this.reachCache, persistent: true };
      }
      this.reachCache = {
        revision,
        rootProjectByModel: new Map(),
        upward: new Map(),
        containedIn: new Map(),
        decomposedBy: new Map(),
      };
      return { cache: this.reachCache, persistent: true };
    }
    return {
      cache: {
        revision: -1,
        rootProjectByModel: new Map(),
        upward: new Map(),
        containedIn: new Map(),
        decomposedBy: new Map(),
      },
      persistent: false,
    };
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

  private upwardReach(candidate: EntityRef, cache: SpatialReachCache): UpwardReach {
    const startKey = refKey(candidate);
    const cached = cache.upward.get(startKey);
    if (cached) return cached;

    const rootKey = this.rootProjectKey(candidate.modelId, cache);
    const nodes = new Set<string>();
    const stack: EntityRef[] = [candidate];
    let reachesProject = false;

    while (stack.length > 0) {
      const current = stack.pop()!;
      const key = refKey(current);
      if (nodes.has(key)) continue;
      nodes.add(key);

      const existing = cache.upward.get(key);
      if (existing) {
        for (const n of existing.nodes) nodes.add(n);
        if (existing.reachesProject) reachesProject = true;
        continue;
      }

      const data = this.query.entityData(current);
      if (!data) continue;
      if (rootKey !== null ? key === rootKey : data.type === 'IfcProject') {
        reachesProject = true;
      }
      for (const parent of this.decompositionParents(current)) {
        stack.push(parent);
      }
      for (const container of this.query.related(current, 'IfcRelContainedInSpatialStructure', 'inverse')) {
        stack.push(container);
      }
    }

    const result: UpwardReach = { nodes, reachesProject };
    cache.upward.set(startKey, result);
    return result;
  }

  /**
   * Pick the preferred parent among `refs` for `origin`:
   * 1. First non-cyclic candidate reachable from the model's first `IfcProject`.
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

      const reach = this.upwardReach(candidate, cache);
      if (reach.nodes.has(originKey)) continue;

      if (firstNonCyclic === null) firstNonCyclic = data;
      if (reach.reachesProject) {
        winner = data;
        break;
      }
    }

    const chosen = winner ?? firstNonCyclic ?? firstValid;
    if (persistent) resultCache.set(originKey, chosen?.ref ?? null);
    return chosen;
  }
}
