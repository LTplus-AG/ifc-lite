/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Run-scoped read and applicability cache for `runRuleSet` (lives for one run only). */

import type {
  ClassificationInfo, IfcDataStore, MaterialInfo,
  extractPropertiesOnDemand, extractQuantitiesOnDemand,
} from '@ifc-lite/parser';
import type { AttrRows } from '../filter/filter-match.js';
import type { FilteredElement } from '../filter/filter-evaluate.js';
import { throwAbort } from '../filter/filter-evaluate-yield.js';
import type { InformationRule } from '../rule-set/rule-set.js';
import type { RuleEngineProgress } from './rule-engine-chunk.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;
type QtySets = ReturnType<typeof extractQuantitiesOnDemand>;

/** Enable the run cache only above this rule count so small sets run the exact uncached path. */
export const RUN_CACHE_MIN_RULES = 10;

export interface StoreReadCache {
  typePsets: Map<number, PsetSets>; mergedPsets: Map<number, PsetSets>;
  typeQtys: Map<number, QtySets>; ownQtys: Map<number, QtySets>; mergedQtys: Map<number, QtySets>;
  attrs: Map<number, AttrRows>; materials: Map<number, readonly MaterialInfo[]>;
  classifications: Map<number, readonly ClassificationInfo[]>;
}

export type RunCache = Map<IfcDataStore, StoreReadCache>;

export interface CachedApplicability {
  elements: readonly FilteredElement[];
  firstTick: readonly [number, number] | null;
  lastTick: readonly [number, number] | null;
}

export function storeCacheOf(cache: RunCache | undefined, store: IfcDataStore): StoreReadCache | undefined {
  if (!cache) return undefined;
  let sc = cache.get(store);
  if (!sc) {
    sc = {
      typePsets: new Map(), mergedPsets: new Map(), typeQtys: new Map(), ownQtys: new Map(),
      mergedQtys: new Map(), attrs: new Map(), materials: new Map(), classifications: new Map(),
    };
    cache.set(store, sc);
  }
  return sc;
}

/** Read from `map` or compute and store only after `read()` returns without throwing. */
export function cachedGet<T>(map: Map<number, T> | undefined, id: number, read: () => T): T {
  if (!map) return read();
  const hit = map.get(id);
  if (hit !== undefined) return hit;
  const value = read();
  map.set(id, value);
  return value;
}

export function applicabilityCacheKey(rule: InformationRule, caseSensitive: boolean): string | null {
  const groups = rule.applicability?.groups;
  if (!Array.isArray(groups)) return null;
  let hasExact = false;
  for (const g of groups) {
    if (!g || !Array.isArray(g.rules)) return null;
    for (const r of g.rules) {
      if (!r || typeof r !== 'object' || r.kind === 'listCondition' || r.kind === 'customGrouping') return null;
      if (r.kind === 'ifcType' && r.exactClass) hasExact = true;
    }
  }
  try {
    let invalid = false;
    const json = JSON.stringify(groups, (key, value) => {
      if (key === 'id') return undefined;
      if (typeof value === 'number' && !Number.isFinite(value)) invalid = true;
      return value;
    });
    return !invalid && json ? (hasExact ? `${json}|${caseSensitive ? 1 : 0}` : json) : null;
  } catch {
    // swallow-ok: non-serializable or damaged rule blocks stay on the uncached path
    return null;
  }
}

export function replayApplicabilityProgress(
  cached: CachedApplicability, ruleIndex: number,
  signal: AbortSignal | undefined, onProgress: ((p: RuleEngineProgress) => void) | undefined,
): void {
  if (!onProgress || !cached.lastTick) return;
  const [first, last] = [cached.firstTick, cached.lastTick];
  if (first && (first[0] !== last[0] || first[1] !== last[1])) {
    onProgress({ ruleIndex, phase: 'applicability', done: first[0], total: first[1] });
    if (signal?.aborted) throwAbort(signal);
  }
  onProgress({ ruleIndex, phase: 'applicability', done: last[0], total: last[1] });
  if (signal?.aborted) throwAbort(signal);
}
