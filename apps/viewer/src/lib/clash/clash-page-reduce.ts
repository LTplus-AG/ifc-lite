/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deterministic page-reduction, deduplication, and lazy element-type builders
 * shared by the multi-worker clash and duplicate runners.
 */

import { compactRow, compactStep } from '@ifc-lite/geometry/compact';
import {
  clashMemberSet, inClashSet, inferClashSeverity, NonFiniteToleranceError,
  type Clash, type ClashDistanceKind, type ClashElementRef, type ClashRule, type ClashStatus,
} from '@ifc-lite/clash';
import {
  catalogClashPairId, catalogElementRef, pairKeyForCatalog, yieldSlice,
  type ClashCatalog, type SharedCoverageTable,
} from './clash-catalog-geom';

const REDUCE_SLICE_MS = 2, U32_MAX = 0xffff_ffff;
export const CHUNK_REBASE_THRESHOLD = 1024;
export const ZERO_ORIGIN: readonly [number, number, number] = [0, 0, 0];
const STATUS_MAP: readonly ClashStatus[] = ['hard', 'clearance', 'touch'];
const DIST_KIND_MAP: readonly ClashDistanceKind[] = ['mesh', 'estimate'];

export function pairMidCoord(aabbs: Float64Array, a: number, b: number, axis: number): number {
  const oa = a * 6 + axis, ob = b * 6 + axis;
  return (Math.max(aabbs[oa], aabbs[ob]) + Math.min(aabbs[oa + 3], aabbs[ob + 3])) * 0.5;
}
function boxPopulated(aabbs: Float64Array, idx: number): boolean {
  const o = idx * 6, x0 = aabbs[o], y0 = aabbs[o + 1], z0 = aabbs[o + 2], x1 = aabbs[o + 3], y1 = aabbs[o + 4], z1 = aabbs[o + 5];
  return Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1) && (x0 !== 0 || y0 !== 0 || z0 !== 0 || x1 !== 0 || y1 !== 0 || z1 !== 0);
}
/** Pick an f64 chunk-local rebase origin (>1 km) from pair overlap midpoints (fallback: flat/compact/instanced origins). */
export function pickChunkOrigin(
  catalog: ClashCatalog, pairsA: readonly number[], pairsB: readonly number[], globalElems: readonly number[],
): readonly [number, number, number] {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const aabbs = catalog.aabbs;
  for (let k = 0; k < pairsA.length; k += 1) {
    const a = pairsA[k], b = pairsB[k];
    if (!boxPopulated(aabbs, a) || !boxPopulated(aabbs, b)) continue;
    const mx = pairMidCoord(aabbs, a, b, 0), my = pairMidCoord(aabbs, a, b, 1), mz = pairMidCoord(aabbs, a, b, 2);
    if (mx < minX) minX = mx; if (mx > maxX) maxX = mx; if (my < minY) minY = my; if (my > maxY) maxY = my; if (mz < minZ) minZ = mz; if (mz > maxZ) maxZ = mz;
  }
  if (minX <= maxX) {
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    return Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) >= CHUNK_REBASE_THRESHOLD ? [cx, cy, cz] : ZERO_ORIGIN;
  }
  let cx = 0, cy = 0, cz = 0, bestMag = 0;
  const consider = (ox: number, oy: number, oz: number) => {
    const mag = Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz));
    if (Number.isFinite(mag) && mag > bestMag) { bestMag = mag; cx = ox; cy = oy; cz = oz; }
  };
  for (let i = 0; i < globalElems.length; i += 1) {
    const g = globalElems[i];
    if (catalog.kind[g] === 0) {
      const parts = catalog.flatParts[g];
      if (!parts) continue;
      for (let p = 0; p < parts.length; p += 1) {
        const { mesh, placedOrigin: o } = parts[p];
        if (mesh.compact) {
          const c = mesh.compact, d = c.origin ?? ZERO_ORIGIN, wOff = c.row * 3;
          const step = c.row >= 0 && wOff + 2 < c.payload.windows.length && (c.row + 1) * 7 <= c.payload.table.length ? compactStep(compactRow(c).level) : 0;
          consider((step > 0 ? c.payload.windows[wOff] * step : 0) - d[0] + o[0], (step > 0 ? c.payload.windows[wOff + 1] * step : 0) - d[1] + o[1], (step > 0 ? c.payload.windows[wOff + 2] * step : 0) - d[2] + o[2]);
        } else consider(o[0], o[1], o[2]);
      }
    } else {
      const slot = catalog.instSlotOfElem[g];
      if (slot >= 0) consider(catalog.instOrigins[slot * 3], catalog.instOrigins[slot * 3 + 1], catalog.instOrigins[slot * 3 + 2]);
    }
  }
  return bestMag >= CHUNK_REBASE_THRESHOLD ? [cx, cy, cz] : ZERO_ORIGIN;
}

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
