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
import { throwAbort, yieldToEventLoop } from '../filter/filter-evaluate-yield.js';
import type { InformationRule } from '../rule-set/rule-set.js';
import type { RuleEngineProgress } from './rule-engine-chunk.js';

type PsetSets = ReturnType<typeof extractPropertiesOnDemand>;
type QtySets = ReturnType<typeof extractQuantitiesOnDemand>;

/** Enable the run cache only above this rule count so small sets run the exact uncached path. */
export const RUN_CACHE_MIN_RULES = 10;

/** Matches `filter-evaluate.ts`'s `DEFAULT_CHUNK_SIZE` so cached hits yield when the scan did. */
const SCAN_CHUNK_SIZE = 20_000;

export interface StoreReadCache {
  mergedPsets: Map<number, PsetSets>;
  typeQtys: Map<number, QtySets>;
  attrs: Map<number, AttrRows>;
  materials: Map<number, readonly MaterialInfo[]>;
  classifications: Map<number, readonly ClassificationInfo[]>;
}

export interface RunCache {
  stores: Map<IfcDataStore, StoreReadCache>;
  /** Properties and list entries `mergedPsets` may still take in, over all models of the run. */
  psetRoom: number;
}

/**
 * Property sets are by far the largest reads (kilobytes per element). An element that would take a
 * run past this many properties and list entries is read again for each rule, so a large model
 * cannot fill the heap.
 */
const MAX_CACHED_PROPERTIES = 500_000;

export function createRunCache(): RunCache {
  return { stores: new Map(), psetRoom: MAX_CACHED_PROPERTIES };
}

export interface CachedApplicability {
  elements: readonly FilteredElement[];
  ticks: ReadonlyArray<readonly [number, number]>;
  yielded: boolean;
}

export function storeCacheOf(cache: RunCache | undefined, store: IfcDataStore): StoreReadCache | undefined {
  if (!cache) return undefined;
  let sc = cache.stores.get(store);
  if (!sc) {
    sc = {
      mergedPsets: new Map(), typeQtys: new Map(),
      attrs: new Map(), materials: new Map(), classifications: new Map(),
    };
    cache.stores.set(store, sc);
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

type SizedProperty = { readonly values?: readonly unknown[]; readonly members?: readonly SizedProperty[] };

/** Properties, plus the entries of their lists and tables and the properties nested in them. */
function propertyCount(properties: readonly SizedProperty[]): number {
  return properties.reduce(
    (sum, p) => sum + 1 + (p.values?.length ?? 0) + (p.members ? propertyCount(p.members) : 0), 0,
  );
}

/** {@link cachedGet} for an element's merged property sets, within the room the run has for them. */
export function cachedPsets(cache: RunCache | undefined, store: IfcDataStore, id: number, read: () => PsetSets): PsetSets {
  const map = storeCacheOf(cache, store)?.mergedPsets;
  const hit = map?.get(id);
  if (hit !== undefined) return hit;
  const sets = read();
  if (cache && map) {
    const size = sets.reduce((sum, set) => sum + propertyCount(set.properties), 1);
    if (size <= cache.psetRoom) {
      map.set(id, sets);
      cache.psetRoom -= size;
    }
  }
  return sets;
}

export function applicabilityCacheKey(rule: InformationRule, caseSensitive: boolean): string | null {
  try {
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
    let invalid = false;
    const json = JSON.stringify(groups, (key, value) => {
      if (key === 'id') return undefined;
      if (typeof value === 'number' && !Number.isFinite(value)) invalid = true;
      return value;
    });
    return !invalid && json ? (hasExact ? `${json}|${caseSensitive ? 1 : 0}` : json) : null;
  } catch {
    // swallow-ok: a rule that cannot be read or serialized stays on the uncached path, which reports it
    return null;
  }
}

export function didScanYield(ticks: ReadonlyArray<readonly [number, number]>): boolean {
  for (let i = 1; i < ticks.length - 1; i++) {
    if (ticks[i][0] - ticks[i - 1][0] >= SCAN_CHUNK_SIZE) return true;
  }
  return false;
}

export async function replayApplicabilityProgress(
  cached: CachedApplicability, ruleIndex: number,
  signal: AbortSignal | undefined, onProgress: ((p: RuleEngineProgress) => void) | undefined,
): Promise<void> {
  const { ticks, yielded } = cached;
  if (onProgress) {
    for (let i = 0; i < ticks.length; i++) {
      if (yielded && i > 0 && i === ticks.length - 1) {
        await yieldToEventLoop();
        if (signal?.aborted) throwAbort(signal);
      }
      onProgress({ ruleIndex, phase: 'applicability', done: ticks[i][0], total: ticks[i][1] });
      if (signal?.aborted) throwAbort(signal);
    }
  } else if (yielded) {
    await yieldToEventLoop();
    if (signal?.aborted) throwAbort(signal);
  }
}
