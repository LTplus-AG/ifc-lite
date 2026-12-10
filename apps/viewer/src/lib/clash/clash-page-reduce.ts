/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic page-reduction, deduplication, and lazy element-type builders
 * shared by the multi-worker clash and duplicate runners.
 */

import {
  inferClashSeverity,
  type Clash,
  type ClashDistanceKind,
  type ClashElementRef,
  type ClashRule,
  type ClashStatus,
} from '@ifc-lite/clash';
import {
  catalogClashPairId,
  catalogElementRef,
  pairKeyForCatalog,
  yieldSlice,
  type ClashCatalog,
  type SharedCoverageTable,
} from './clash-catalog-geom';

const REDUCE_SLICE_MS = 2;

export interface RawFinding {
  origIdx: number;
  a: number;
  b: number;
  status: ClashStatus;
  distance: number;
  distanceKind: ClashDistanceKind;
  depthFloor: number | undefined;
  point: [number, number, number];
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

function mostSevere(candStatus: ClashStatus, candDist: number, cur: Clash): boolean {
  const rank: Record<ClashStatus, number> = { hard: 0, clearance: 0, touch: 1 };
  const diff = rank[candStatus] - rank[cur.status];
  return diff !== 0 ? diff < 0 : candDist < cur.distance;
}

export function withoutMembership(rule: ClashRule): ClashRule {
  if (!rule.membersA && !rule.membersB) return rule;
  const { membersA: _a, membersB: _b, ...config } = rule;
  return config;
}

export function catalogPairKeysUnique(catalog: ClashCatalog): boolean {
  if (catalog.count * catalog.count > Number.MAX_SAFE_INTEGER / 128) return false;
  const seenKeys = new Set<string>();
  for (let i = 0; i < catalog.count; i += 1) {
    const k = pairKeyForCatalog(catalog, i);
    if (seenKeys.has(k)) return false;
    seenKeys.add(k);
  }
  return true;
}

/**
 * Reduce one broad-phase page's raw worker findings in deterministic ordinal
 * order, yielding every <= 2 ms so viewport orbit and Cancel stay responsive.
 */
export async function reducePageFindings(
  catalog: ClashCatalog,
  rule: ClashRule,
  pageFindings: RawFinding[],
  refCache: Array<ClashElementRef | undefined>,
  seen: Map<string | number, number>,
  useNumericKey: boolean,
  ruleStride: number,
  clashes: Clash[],
  signal?: AbortSignal,
): Promise<void> {
  pageFindings.sort((x, y) => x.origIdx - y.origIdx);
  let sliceStart = performance.now();
  const count = catalog.count;
  const getRef = (idx: number): ClashElementRef => {
    let r = refCache[idx];
    if (!r) {
      r = catalogElementRef(catalog, idx);
      refCache[idx] = r;
    }
    return r;
  };

  for (let i = 0; i < pageFindings.length; i += 1) {
    if ((i & 511) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    const f = pageFindings[i];
    const id = catalogClashPairId(rule.id, pairKeyForCatalog(catalog, f.a), pairKeyForCatalog(catalog, f.b));
    let dedupKey: string | number = id;
    if (useNumericKey) {
      const lo = f.a < f.b ? f.a : f.b;
      const hi = f.a < f.b ? f.b : f.a;
      dedupKey = ruleStride + lo * count + hi;
    }
    const existing = seen.get(dedupKey);
    if (existing !== undefined && !mostSevere(f.status, f.distance, clashes[existing])) continue;
    const refA = getRef(f.a);
    const refB = getRef(f.b);
    const record: Clash = {
      id, a: refA, b: refB, rule: rule.id, status: f.status, distance: f.distance,
      distanceKind: f.distanceKind,
      ...(f.depthFloor !== undefined ? { depthFloor: f.depthFloor } : {}),
      point: f.point, bounds: f.bounds,
      severity: rule.severity ?? inferClashSeverity(refA.tag, refB.tag),
    };
    if (existing !== undefined) clashes[existing] = record;
    else { seen.set(dedupKey, clashes.length); clashes.push(record); }
  }
}

/** Lazy cached `{ model, key, tag }[]` builder so 130k+ objects allocate only when a host subscriber reads `elementTypes`. */
export function createLazyElementTypesBuilder(
  sharedTable: SharedCoverageTable,
  tags: readonly string[],
  count: number,
): () => Array<{ model: string; key: string; tag: string }> {
  let cached: Array<{ model: string; key: string; tag: string }> | null = null;
  return () => {
    if (!cached) {
      cached = new Array(count);
      for (let i = 0; i < count; i += 1) {
        cached[i] = {
          model: sharedTable.modelIds[sharedTable.modelIdx[i]],
          key: sharedTable.keys[i],
          tag: tags[i],
        };
      }
    }
    return cached;
  };
}
