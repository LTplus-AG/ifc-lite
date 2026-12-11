/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Time-slice filtering, clustering and sorting before the atomic store commit. */
import {
  CLASH_RULE_PRESETS, DISCIPLINES, SEVERITY_RANK, groupClashes, penetrationDepth,
  type Clash, type ClashGroup, type ClashResult, type ClashSeverity, type ClashSortBy, type ClashSummary, type Vec3,
} from '@ifc-lite/clash';
import { exclusionMatches, type ClashExclusionRule } from '@/lib/clash/exclusions';
import { cachePresortedClashes, type PrecomputedClashProjection } from '@/store/slices/clash-result-projection';
import { yieldSlice } from './clash-catalog';

const SLICE_MS = 2, DEFAULT_EPSILON = 1.5, MIN_NORMAL_F64 = 2.2250738585072014e-308;

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const typePairKey = (c: Clash): string => (c.a.tag <= c.b.tag ? `${c.a.tag}|${c.b.tag}` : `${c.b.tag}|${c.a.tag}`);
const distSq3 = (a: Vec3, b: Vec3): number => {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
};

export async function maybeYield(sliceStart: number, signal?: AbortSignal): Promise<number> {
  if (!signal?.aborted && performance.now() - sliceStart < SLICE_MS) return sliceStart;
  await yieldSlice();
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  return performance.now();
}

function disciplineForRule(rule: string): string | undefined {
  const preset = CLASH_RULE_PRESETS.find((p) => p.id === rule);
  if (preset) return preset.name;
  const upper = rule.toUpperCase();
  for (const info of Object.values(DISCIPLINES)) if (upper === info.code) return info.label;
  return undefined;
}

async function makeClusterGroup(members: Clash[], title: string, discipline: string | undefined, signal?: AbortSignal): Promise<ClashGroup> {
  const min: Vec3 = [...members[0].bounds.min], max: Vec3 = [...members[0].bounds.max];
  const point: Vec3 = [0, 0, 0], ids: string[] = [];
  let severity = members[0].severity, sliceStart = performance.now();
  for (const m of members) {
    if ((ids.length & 511) === 511) sliceStart = await maybeYield(sliceStart, signal);
    ids.push(m.id);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], m.bounds.min[k]);
      max[k] = Math.max(max[k], m.bounds.max[k]);
      point[k] += m.point[k];
    }
    if (SEVERITY_RANK[m.severity] < SEVERITY_RANK[severity]) severity = m.severity;
  }
  // Stream the oracle's newline-prefixed, sorted IDs as UTF-16LE FNV-1a.
  let hash = 0x811c9dc5, units = 0;
  for (const id of await mergeSortAsync(ids, cmpStr, signal)) {
    for (let i = -1; i < id.length; i++) {
      if ((++units & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
      const code = i < 0 ? 10 : id.charCodeAt(i);
      hash = Math.imul(hash ^ (code & 255), 16777619);
      hash = Math.imul(hash ^ (code >>> 8), 16777619);
    }
  }
  for (let k = 0; k < 3; k++) point[k] = members.length === 1 ? members[0].point[k] : point[k] / members.length;
  const id = `grp-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  return { id, title, members, bounds: { min, max }, representativePoint: point, severity, ...(discipline === undefined ? {} : { discipline }) };
}

export async function mergeSortAsync<T>(input: readonly T[], cmp: (a: T, b: T) => number, signal?: AbortSignal): Promise<T[]> {
  const n = input.length;
  let src = input.slice(), dst = new Array<T>(n);
  let sliceStart = performance.now();
  for (let width = 1; width < n; width <<= 1) {
    for (let left = 0; left < n; left += width * 2) {
      const mid = Math.min(left + width, n), right = Math.min(left + width * 2, n);
      let i = left, j = mid;
      for (let k = left; k < right; k++) {
        if ((k & 1023) === 0) sliceStart = await maybeYield(sliceStart, signal);
        dst[k] = j === right || (i < mid && cmp(src[i], src[j]) <= 0) ? src[i++] : src[j++];
      }
    }
    const swap = src; src = dst; dst = swap;
  }
  return src;
}

function clashComparator(by: ClashSortBy): (a: Clash, b: Clash) => number {
  if (by === 'depth') return (a, b) => penetrationDepth(b) - penetrationDepth(a) || cmpStr(a.id, b.id);
  if (by === 'distance') return (a, b) => a.distance - b.distance || cmpStr(a.id, b.id);
  return (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || penetrationDepth(b) - penetrationDepth(a) || cmpStr(a.id, b.id);
}

async function applyExclusionsAsync(
  raw: ClashResult,
  rules: readonly ClashExclusionRule[],
  signal?: AbortSignal,
): Promise<{ result: ClashResult; counts: Map<string, number>; suppressed: number }> {
  const counts = new Map<string, number>();
  for (const rule of rules) counts.set(rule.id, 0);
  if (rules.length === 0) return { result: raw, counts, suppressed: 0 };

  const kept: Clash[] = [];
  let suppressed = 0, comparisons = 0;
  let sliceStart = performance.now();
  for (let i = 0; i < raw.clashes.length; i += 1) {
    if ((i & 255) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const clash = raw.clashes[i];
    let drop = false;
    for (let r = 0; r < rules.length; r += 1) {
      if ((++comparisons & 1023) === 0) sliceStart = await maybeYield(sliceStart, signal);
      const rule = rules[r];
      if (!exclusionMatches(rule, clash.a, clash.b)) continue;
      counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
      if (rule.enabled) drop = true;
    }
    if (drop) suppressed += 1; else kept.push(clash);
  }
  if (suppressed === 0) return { result: raw, counts, suppressed: 0 };

  const summary = await summarizeAsync(kept, signal);
  return { result: { ...raw, clashes: kept, summary }, counts, suppressed };
}

export async function summarizeAsync(kept: Clash[], signal?: AbortSignal): Promise<ClashSummary> {
  const byRule = new Map<string, number>(), byTypePair = new Map<string, number>();
  const bySeverity: Record<ClashSeverity, number> = { critical: 0, major: 0, minor: 0, info: 0 };
  let sliceStart = performance.now();
  for (let i = 0; i < kept.length; i += 1) {
    if ((i & 511) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const c = kept[i];
    byRule.set(c.rule, (byRule.get(c.rule) ?? 0) + 1);
    const pair = c.a.tag <= c.b.tag ? `${c.a.tag} vs ${c.b.tag}` : `${c.b.tag} vs ${c.a.tag}`;
    byTypePair.set(pair, (byTypePair.get(pair) ?? 0) + 1);
    bySeverity[c.severity] += 1;
  }
  return { total: kept.length, byRule: Object.fromEntries(byRule), byTypePair: Object.fromEntries(byTypePair), bySeverity };
}

async function clusterInt32GridAsync(
  bucket: readonly Clash[], epsilon: number, epsilonSq: number,
  find: (x: number) => number, union: (a: number, b: number) => void, signal?: AbortSignal,
): Promise<boolean> {
  const n = bucket.length;
  if (!(n > 64 && n < 16_000_000 && epsilon > 0 && Number.isFinite(epsilon) && Number.isFinite(epsilonSq) && epsilonSq >= MIN_NORMAL_F64)) return false;
  let sliceStart = performance.now(), visits = 0;
  const int32Max = 2_000_000_000 * epsilon;
  for (let i = 0; i < n; i += 1) {
    if ((i & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const p = bucket[i].point;
    if ((Number.isFinite(p[0]) && Math.abs(p[0]) > int32Max)
      || (Number.isFinite(p[1]) && Math.abs(p[1]) > int32Max)
      || (Number.isFinite(p[2]) && Math.abs(p[2]) > int32Max)) return false;
  }
  let cap = 128;
  while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const slotX = new Int32Array(cap), slotY = new Int32Array(cap), slotZ = new Int32Array(cap);
  const head = new Int32Array(cap).fill(-1), next = new Int32Array(n).fill(-1);

  for (let i = 0; i < n; i += 1) {
    if ((i & 255) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const p = bucket[i].point;
    const px = p[0], py = p[1], pz = p[2];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
    const padX = epsilon + 1e-13 * Math.max(epsilon, Math.abs(px));
    const padY = epsilon + 1e-13 * Math.max(epsilon, Math.abs(py));
    const padZ = epsilon + 1e-13 * Math.max(epsilon, Math.abs(pz));
    const xLo = Math.floor((px - padX) / epsilon) | 0, xHi = Math.floor((px + padX) / epsilon) | 0;
    const yLo = Math.floor((py - padY) / epsilon) | 0, yHi = Math.floor((py + padY) / epsilon) | 0;
    const zLo = Math.floor((pz - padZ) / epsilon) | 0, zHi = Math.floor((pz + padZ) / epsilon) | 0;
    for (let cx = xLo; cx <= xHi; cx += 1) {
      const hx = Math.imul(cx, 73856093);
      for (let cy = yLo; cy <= yHi; cy += 1) {
        const hxy = hx ^ Math.imul(cy, 19349663);
        for (let cz = zLo; cz <= zHi; cz += 1) {
          let s = (hxy ^ Math.imul(cz, 83492791)) & mask;
          while (true) {
            const h = head[s];
            if (h === -1) break;
            if (slotX[s] === cx && slotY[s] === cy && slotZ[s] === cz) {
              for (let j = h; j !== -1; j = next[j]) {
                if ((++visits & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
                if (find(i) !== find(j) && distSq3(p, bucket[j].point) <= epsilonSq) union(i, j);
              }
              break;
            }
            s = (s + 1) & mask;
          }
        }
      }
    }
    const cx = Math.floor(px / epsilon) | 0, cy = Math.floor(py / epsilon) | 0, cz = Math.floor(pz / epsilon) | 0;
    let s = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & mask;
    while (true) {
      const h = head[s];
      if (h === -1) { slotX[s] = cx; slotY[s] = cy; slotZ[s] = cz; head[s] = i; break; }
      if (slotX[s] === cx && slotY[s] === cy && slotZ[s] === cz) { next[i] = h; head[s] = i; break; }
      s = (s + 1) & mask;
    }
  }
  return true;
}

async function clusterClashesAsync(result: ClashResult, epsilon: number, signal?: AbortSignal): Promise<ClashGroup[]> {
  const partitions = new Map<string, Clash[]>();
  let sliceStart = performance.now();
  for (let i = 0; i < result.clashes.length; i += 1) {
    if ((i & 511) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const c = result.clashes[i], key = `${c.rule}\n${typePairKey(c)}`;
    const bucket = partitions.get(key);
    if (bucket) bucket.push(c); else partitions.set(key, [c]);
  }
  const eps = epsilon ?? DEFAULT_EPSILON, epsSq = eps * eps;
  const groups: ClashGroup[] = [];

  for (const bucket of partitions.values()) {
    const n = bucket.length;
    if (n <= 64) {
      sliceStart = await maybeYield(sliceStart, signal);
      groups.push(...groupClashes({ ...result, clashes: bucket }, { by: 'cluster', epsilon: eps }));
      continue;
    }
    const parent = new Int32Array(n), rank = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) parent[i] = i;
    const find = (x: number): number => {
      let cur = x;
      while (parent[cur] !== cur) { parent[cur] = parent[parent[cur]]; cur = parent[cur]; }
      return cur;
    };
    const union = (a: number, b: number): void => {
      const ra = find(a), rb = find(b);
      if (ra === rb) return;
      if (rank[ra] < rank[rb]) parent[ra] = rb;
      else if (rank[ra] > rank[rb]) parent[rb] = ra;
      else { parent[rb] = ra; rank[ra] += 1; }
    };
    if (!(await clusterInt32GridAsync(bucket, eps, epsSq, find, union, signal))) {
      groups.push(...groupClashes({ ...result, clashes: bucket }, { by: 'cluster', epsilon: eps }));
      continue;
    }
    const byRoot = new Map<number, Clash[]>();
    sliceStart = performance.now();
    for (let i = 0; i < n; i += 1) {
      if ((i & 511) === 0) sliceStart = await maybeYield(sliceStart, signal);
      const root = find(i), members = byRoot.get(root);
      if (members) members.push(bucket[i]); else byRoot.set(root, [bucket[i]]);
    }
    const sample0 = bucket[0], discipline = disciplineForRule(sample0.rule);
    const title = `${typePairKey(sample0).replaceAll('|', ' vs ')} (${sample0.rule})`;
    let emitted = 0;
    for (const members of byRoot.values()) {
      if ((emitted & 255) === 0) sliceStart = await maybeYield(sliceStart, signal);
      groups.push(await makeClusterGroup(members, title, discipline, signal));
      emitted += 1;
    }
  }
  return mergeSortAsync(
    groups,
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.members.length - a.members.length || cmpStr(a.id, b.id),
    signal,
  );
}

export async function prepareClashPublishAsync(
  raw: ClashResult, rules: readonly ClashExclusionRule[], clusterEpsilon: number, sortBy: ClashSortBy,
  opts?: { skipClusters?: boolean; signal?: AbortSignal },
): Promise<PrecomputedClashProjection> {
  const signal = opts?.signal;
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const { result, counts, suppressed } = await applyExclusionsAsync(raw, rules, signal);
  const clashGroups = opts?.skipClusters ? null : await clusterClashesAsync(result, clusterEpsilon, signal);
  const sorted = await mergeSortAsync(result.clashes, clashComparator(sortBy), signal);
  cachePresortedClashes(result.clashes, sortBy, sorted);
  return {
    rawResult: raw, rulesRef: rules, clusterEpsilon,
    clashResult: result, clashGroups, clashGroupsKind: clashGroups ? 'derived' : null,
    clashExclusionCounts: counts, clashSuppressedCount: suppressed,
  };
}
