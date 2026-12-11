/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic page-reduction, deduplication, and lazy element-type builders
 * shared by the multi-worker clash and duplicate runners.
 */

import {
  clashMemberSet, inClashSet, inferClashSeverity, NonFiniteToleranceError,
  type Clash, type ClashDistanceKind, type ClashElementRef, type ClashRule, type ClashStatus,
} from '@ifc-lite/clash';
import {
  catalogClashPairId, catalogElementRef, pairKeyForCatalog, yieldSlice,
  type ClashCatalog, type SharedCoverageTable,
} from './clash-catalog-geom';

const REDUCE_SLICE_MS = 2, U32_MAX = 0xffff_ffff;
const STATUS_MAP: readonly ClashStatus[] = ['hard', 'clearance', 'touch'];
const DIST_KIND_MAP: readonly ClashDistanceKind[] = ['mesh', 'estimate'];

/** Resolve exact JS rule cap and Rust u32 broad-phase cap (`U32_MAX` = uncapped in Rust, enforced in JS above `U32_MAX - 1`). */
export function resolveRuleCap(remaining: number): { ruleCap: number; maxPairsU32: number } {
  const ruleCap = remaining === Infinity ? Infinity : Number.isFinite(remaining) ? Math.max(0, Math.floor(remaining)) : 0;
  return { ruleCap, maxPairsU32: ruleCap >= U32_MAX ? U32_MAX : ruleCap };
}
export function sliceBroadPageForCap(
  pairs: Uint32Array, accepted: number, dropped: number, seenSoFar: number, ruleCap: number,
): { pairs: Uint32Array; accepted: number; dropped: number } {
  if (!Number.isFinite(ruleCap) || ruleCap < U32_MAX) return { pairs, accepted, dropped };
  const keep = Math.max(0, Math.min(accepted, Math.floor(ruleCap - seenSoFar)));
  return keep < accepted ? { pairs: pairs.subarray(0, keep * 2), accepted: keep, dropped: dropped + (accepted - keep) } : { pairs, accepted, dropped };
}

export interface RawFinding {
  origIdx: number; a: number; b: number; status: ClashStatus; distance: number;
  distanceKind: ClashDistanceKind; depthFloor: number | undefined;
  point: [number, number, number]; bounds: { min: [number, number, number]; max: [number, number, number] };
}

/** Decode packed worker chunk results into world-space RawFindings, restoring `chunkOrigin` in f64. */
export function appendChunkFindings(
  meta: Uint32Array, floats: Float64Array, pagePairs: Uint32Array,
  chunkOrigin: readonly [number, number, number], out: RawFinding[],
): number {
  if (meta.length < 3) throw new Error('Truncated clash chunk metadata');
  if (meta[1] > 0) throw new Error(`Clash chunk rejected ${meta[1]} invalid element(s)`);
  const count = meta[2];
  if (meta.length < 3 + count * 2 || floats.length < count * 11) throw new Error('Truncated clash chunk result payload');
  const [cx, cy, cz] = chunkOrigin;
  for (let r = 0; r < count; r += 1) {
    const localPair = meta[3 + r * 2];
    if (localPair * 2 + 1 >= pagePairs.length) continue;
    const fl = meta[3 + r * 2 + 1], fb = r * 11, df = floats[fb + 1];
    out.push({
      origIdx: localPair, a: pagePairs[localPair * 2], b: pagePairs[localPair * 2 + 1],
      status: STATUS_MAP[fl & 0xff] ?? 'hard', distance: floats[fb],
      distanceKind: DIST_KIND_MAP[(fl >> 8) & 0xff] ?? 'estimate', depthFloor: Number.isNaN(df) ? undefined : df,
      point: [floats[fb + 2] + cx, floats[fb + 3] + cy, floats[fb + 4] + cz],
      bounds: { min: [floats[fb + 5] + cx, floats[fb + 6] + cy, floats[fb + 7] + cz], max: [floats[fb + 8] + cx, floats[fb + 9] + cy, floats[fb + 10] + cz] },
    });
  }
  return meta[0];
}

function mostSevere(candStatus: ClashStatus, candDist: number, cur: Clash): boolean {
  const rank: Record<ClashStatus, number> = { hard: 0, clearance: 0, touch: 1 };
  const diff = rank[candStatus] - rank[cur.status];
  return diff !== 0 ? diff < 0 : candDist < cur.distance;
}

/** Validate finite rule tolerance and clearance before skipping empty rule groups. */
export function resolveRuleThresholds(
  rule: ClashRule, fallbackTolerance: number,
): { ruleTolerance: number; isClearance: boolean; clearance: number; margin: number } {
  const ruleTolerance = rule.tolerance ?? fallbackTolerance;
  if (!Number.isFinite(ruleTolerance)) throw new NonFiniteToleranceError(`rule "${rule.id}".tolerance`, ruleTolerance);
  const isClearance = rule.mode === 'clearance', clearance = rule.clearance ?? 0;
  if (isClearance && !Number.isFinite(clearance)) throw new NonFiniteToleranceError(`rule "${rule.id}".clearance`, clearance);
  return { ruleTolerance, isClearance, clearance, margin: Math.max(ruleTolerance, isClearance ? clearance : 0) };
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
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const k = pairKeyForCatalog(catalog, i);
    if (seenKeys.has(k)) return false;
    seenKeys.add(k);
  }
  return true;
}

/** Reduce one broad-phase page's raw worker findings in deterministic ordinal order (<= 2 ms slices). */
export async function reducePageFindings(
  catalog: ClashCatalog, rule: ClashRule, pageFindings: RawFinding[],
  refCache: Array<ClashElementRef | undefined>, seen: Map<string | number, number>,
  useNumericKey: boolean, ruleStride: number, clashes: Clash[], signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  pageFindings.sort((x, y) => x.origIdx - y.origIdx);
  let sliceStart = performance.now();
  const count = catalog.count, getRef = (idx: number): ClashElementRef => (refCache[idx] ??= catalogElementRef(catalog, idx));
  for (let i = 0; i < pageFindings.length; i += 1) {
    if ((i & 511) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const f = pageFindings[i];
    const id = catalogClashPairId(rule.id, pairKeyForCatalog(catalog, f.a), pairKeyForCatalog(catalog, f.b));
    const lo = f.a < f.b ? f.a : f.b, hi = f.a < f.b ? f.b : f.a;
    // Matches orchestrator.ts:193-209: unique `id` per emitted clash; repeated GlobalIds get distinct `id`s via `ambiguousModelKeys`.
    const dedupKey: string | number = useNumericKey ? ruleStride + lo * count + hi : id;
    const existing = seen.get(dedupKey);
    if (existing !== undefined && !mostSevere(f.status, f.distance, clashes[existing])) continue;
    const refA = getRef(f.a), refB = getRef(f.b);
    const record: Clash = {
      id, a: refA, b: refB, rule: rule.id, status: f.status, distance: f.distance, distanceKind: f.distanceKind,
      ...(f.depthFloor !== undefined ? { depthFloor: f.depthFloor } : {}),
      point: f.point, bounds: f.bounds, severity: rule.severity ?? inferClashSeverity(refA.tag, refB.tag),
    };
    if (existing !== undefined) clashes[existing] = record;
    else { seen.set(dedupKey, clashes.length); clashes.push(record); }
  }
}

export interface ResolvedRuleGroup { groupA: Uint32Array; groupB: Uint32Array | null; fromA: boolean; fromB: boolean; }

/** Resolve rules and per-rule index groups time-sliced (zero 130k stub allocation for static rules). */
export async function resolveCatalogRuleGroups(
  catalog: ClashCatalog,
  rulesOrBuild: ClashRule[] | ((elements: ReadonlyArray<{ model: string; key: string; ref: number; tag: string }>) => ClashRule[]),
  signal?: AbortSignal, fallbackTolerance?: number,
): Promise<{ rules: ClashRule[]; ruleGroups: ResolvedRuleGroup[] }> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  let rules: ClashRule[];
  if (typeof rulesOrBuild === 'function') {
    const stubs = new Array<{ model: string; key: string; ref: number; tag: string }>(catalog.count);
    let sliceStart = performance.now();
    for (let i = 0; i < catalog.count; i += 1) {
      if ((i & 4095) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
        await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
      }
      stubs[i] = { model: catalog.modelIds[catalog.modelIdx[i]], key: catalog.keys[i], ref: catalog.refs[i], tag: catalog.tags[i] };
    }
    rules = rulesOrBuild(stubs);
  } else rules = rulesOrBuild;

  const ruleGroups: ResolvedRuleGroup[] = [], cursor = { model: '', key: '', ref: 0, tag: '' };
  for (const rule of rules) {
    if (fallbackTolerance !== undefined) resolveRuleThresholds(rule, fallbackTolerance);
    const membersA = clashMemberSet(rule.membersA), membersB = clashMemberSet(rule.membersB);
    const gA: number[] = [], gB: number[] | null = rule.b !== undefined || rule.membersB !== undefined ? [] : null;
    let sliceStart = performance.now();
    for (let i = 0; i < catalog.count; i += 1) {
      if ((i & 4095) === 0 && performance.now() - sliceStart >= REDUCE_SLICE_MS) {
        await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
      }
      cursor.model = catalog.modelIds[catalog.modelIdx[i]]; cursor.key = catalog.keys[i];
      cursor.ref = catalog.refs[i]; cursor.tag = catalog.tags[i];
      if (inClashSet(cursor, rule.a, membersA)) gA.push(i);
      if (gB && inClashSet(cursor, rule.b ?? '', membersB)) gB.push(i);
    }
    ruleGroups.push({ groupA: Uint32Array.from(gA), groupB: gB ? Uint32Array.from(gB) : null, fromA: Boolean(membersA), fromB: Boolean(membersB) });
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
