/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic page-reduction, deduplication, and lazy element-type builders
 * shared by the multi-worker clash and duplicate runners.
 */

import {
  clashMemberSet, inClashSet, inferClashSeverity,
  type Clash, type ClashDistanceKind, type ClashElementRef, type ClashRule, type ClashStatus,
} from '@ifc-lite/clash';
import {
  catalogClashPairId, catalogElementRef, pairKeyForCatalog, yieldSlice,
  type ClashCatalog, type SharedCoverageTable,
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

export async function catalogPairKeysUnique(catalog: ClashCatalog, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  if (catalog.count * catalog.count > Number.MAX_SAFE_INTEGER / 128) return false;
  const seenKeys = new Set<string>();
  let sliceStart = performance.now();
  for (let i = 0; i < catalog.count; i += 1) {
    if ((i & 2047) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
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
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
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

export interface ResolvedRuleGroup {
  groupA: Uint32Array;
  groupB: Uint32Array | null;
  fromA: boolean;
  fromB: boolean;
}

/** Resolve rules and per-rule index groups time-sliced (zero 130k stub allocation for static rules). */
export async function resolveCatalogRuleGroups(
  catalog: ClashCatalog,
  rulesOrBuild: ClashRule[] | ((elements: ReadonlyArray<{ model: string; key: string; ref: number; tag: string }>) => ClashRule[]),
  signal?: AbortSignal,
): Promise<{ rules: ClashRule[]; ruleGroups: ResolvedRuleGroup[] }> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  let rules: ClashRule[];
  if (typeof rulesOrBuild === 'function') {
    const stubs = new Array<{ model: string; key: string; ref: number; tag: string }>(catalog.count);
    let sliceStart = performance.now();
    for (let i = 0; i < catalog.count; i += 1) {
      if ((i & 4095) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
        await yieldSlice();
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        sliceStart = performance.now();
      }
      stubs[i] = { model: catalog.modelIds[catalog.modelIdx[i]], key: catalog.keys[i], ref: catalog.refs[i], tag: catalog.tags[i] };
    }
    rules = rulesOrBuild(stubs);
  } else {
    rules = rulesOrBuild;
  }

  const ruleGroups: ResolvedRuleGroup[] = [];
  const cursor = { model: '', key: '', ref: 0, tag: '' };
  for (const rule of rules) {
    const membersA = clashMemberSet(rule.membersA);
    const membersB = clashMemberSet(rule.membersB);
    const hasB = rule.b !== undefined || rule.membersB !== undefined;
    const gA: number[] = [];
    const gB: number[] | null = hasB ? [] : null;
    let sliceStart = performance.now();
    for (let i = 0; i < catalog.count; i += 1) {
      if ((i & 4095) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
        await yieldSlice();
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        sliceStart = performance.now();
      }
      cursor.model = catalog.modelIds[catalog.modelIdx[i]];
      cursor.key = catalog.keys[i];
      cursor.ref = catalog.refs[i];
      cursor.tag = catalog.tags[i];
      if (inClashSet(cursor, rule.a, membersA)) gA.push(i);
      if (gB && inClashSet(cursor, rule.b ?? '', membersB)) gB.push(i);
    }
    ruleGroups.push({
      groupA: Uint32Array.from(gA),
      groupB: gB ? Uint32Array.from(gB) : null,
      fromA: Boolean(membersA),
      fromB: Boolean(membersB),
    });
  }
  return { rules, ruleGroups };
}

/** Lazy cached `{ model, key, tag }[]` builder so 130k+ objects allocate only when a host subscriber reads `elementTypes`. */
export function createLazyElementTypesBuilder(
  sharedTable: SharedCoverageTable, tags: readonly string[], count: number,
): () => Array<{ model: string; key: string; tag: string }> {
  let cached: Array<{ model: string; key: string; tag: string }> | null = null;
  return () => {
    if (!cached) {
      cached = new Array(count);
      for (let i = 0; i < count; i += 1) {
        cached[i] = { model: sharedTable.modelIds[sharedTable.modelIdx[i]], key: sharedTable.keys[i], tag: tags[i] };
      }
    }
    return cached;
  };
}
