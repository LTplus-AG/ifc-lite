/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry decoding, exact AABB helpers, element ref builders, and compact
 * shared-table `ClashRuleCoverage` for {@link ClashCatalog}.
 */

import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import type { CompactRef, MeshData } from '@ifc-lite/geometry';
import type { ClashElementRef, ClashRuleCoverage } from '@ifc-lite/clash';
import type { ClashFederationIdentity } from './federation-identity';
import type { CompactStepExclusions } from './clash-compact-exclusions';
import { absorbF32WorldBounds, exactInstancedBoundsScan } from './clash-interval-bounds';

export interface FlatPartRef {
  readonly mesh: MeshData;
  readonly placedOrigin: readonly [number, number, number];
}

export interface InstancedOccurrenceRef {
  readonly protoId: number;
  readonly mat3: readonly [number, number, number, number, number, number, number, number, number];
  readonly origin: readonly [number, number, number];
  readonly occurrenceKey: string;
}

export interface PrototypeEntry {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly localMin: readonly [number, number, number];
  readonly localMax: readonly [number, number, number];
  readonly allFinite: boolean;
}

/** Lightweight zero-materialization clash catalog (freed immediately in `finally`). */
export interface ClashCatalog {
  readonly count: number;
  readonly modelIds: string[];
  readonly modelNames: string[];
  readonly modelIdx: Uint16Array;
  readonly keys: string[];
  readonly refs: Int32Array;
  readonly localRefs: Int32Array;
  readonly tags: string[];
  readonly names: (string | undefined)[];
  readonly objectIds: Uint32Array;
  /** Conservative outward bounds (f64, 6 per element) for broad phase. */
  readonly aabbs: Float64Array;
  /** 1 when `aabbs[e*6..e*6+6]` is already exact, 0 when conservatively outward-rounded. */
  readonly aabbIsExact: Uint8Array;
  /** Triangle count per element (used by PoolMemoryBudget before packing). */
  readonly approxTris: Uint32Array;
  /** 0 = flat (index into flatParts), 1 = instanced (index into instRefs). */
  readonly kind: Uint8Array;
  readonly flatParts: (FlatPartRef[] | undefined)[];
  readonly instRefs: (InstancedOccurrenceRef | undefined)[];
  readonly prototypes: PrototypeEntry[];
  readonly exclusions: CompactStepExclusions;
  readonly federationIdentity: ClashFederationIdentity;
  /** `${modelSlot}\0${key}` entries shared by > 1 distinct ref (ambiguity flag). */
  readonly ambiguousModelKeys: Set<string>;
}

/** Decode ONE flat element (1 or more sub-meshes) transiently into world f32 positions + u32 indices. */
export function decodeFlatElementGeometry(
  parts: readonly FlatPartRef[],
): { positions: Float32Array; indices: Uint32Array } {
  if (parts.length === 1) {
    const { mesh, placedOrigin } = parts[0];
    if (mesh.compact) {
      const decodeOrigin = mesh.compact.origin ?? ([0, 0, 0] as const);
      return decodeCompactPositionsIndices(mesh.compact as CompactRef, decodeOrigin, placedOrigin);
    }
    const apply = placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0;
    if (!apply) {
      return { positions: mesh.positions, indices: mesh.indices };
    }
    const src = mesh.positions;
    const out = new Float32Array(src.length);
    const ox = placedOrigin[0], oy = placedOrigin[1], oz = placedOrigin[2];
    for (let i = 0; i + 2 < src.length; i += 3) {
      out[i] = src[i] + ox;
      out[i + 1] = src[i + 1] + oy;
      out[i + 2] = src[i + 2] + oz;
    }
    return { positions: out, indices: mesh.indices };
  }

  const decoded: Array<{ positions: Float32Array; indices: Uint32Array }> = [];
  let totalPos = 0, totalIdx = 0;
  for (const part of parts) {
    const piece = decodeFlatElementGeometry([part]);
    decoded.push(piece);
    totalPos += piece.positions.length;
    totalIdx += piece.indices.length;
  }
  const positions = new Float32Array(totalPos);
  const indices = new Uint32Array(totalIdx);
  let posOff = 0, idxOff = 0, vertBase = 0;
  for (const piece of decoded) {
    positions.set(piece.positions, posOff);
    for (let i = 0; i < piece.indices.length; i += 1) {
      indices[idxOff + i] = piece.indices[i] + vertBase;
    }
    posOff += piece.positions.length;
    idxOff += piece.indices.length;
    vertBase += piece.positions.length / 3;
  }
  return { positions, indices };
}

/** Decode ONE catalog element (flat OR instanced) into exact world f32 triangles. */
export function decodeCatalogElementGeometry(
  catalog: ClashCatalog,
  idx: number,
): { positions: Float32Array; indices: Uint32Array } {
  if (catalog.kind[idx] === 0) {
    const parts = catalog.flatParts[idx];
    return parts ? decodeFlatElementGeometry(parts) : { positions: new Float32Array(0), indices: new Uint32Array(0) };
  }
  const inst = catalog.instRefs[idx];
  if (!inst) return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  const proto = catalog.prototypes[inst.protoId];
  const src = proto.positions;
  const out = new Float32Array(src.length);
  const [m0, m1, m2, m4, m5, m6, m8, m9, m10] = inst.mat3;
  const [ox, oy, oz] = inst.origin;
  const applyOrigin = ox !== 0 || oy !== 0 || oz !== 0;
  for (let i = 0; i + 2 < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    const lx = Math.fround(m0 * x + m4 * y + m8 * z);
    const ly = Math.fround(m1 * x + m5 * y + m9 * z);
    const lz = Math.fround(m2 * x + m6 * y + m10 * z);
    if (applyOrigin) {
      out[i] = lx + ox;
      out[i + 1] = ly + oy;
      out[i + 2] = lz + oz;
    } else {
      out[i] = lx;
      out[i + 1] = ly;
      out[i + 2] = lz;
    }
  }
  return { positions: out, indices: proto.indices };
}

/** Compute exact world-space f64 AABB for element `idx` (no permanent hydration). */
export function computeExactElementAabb(
  catalog: ClashCatalog,
  idx: number,
  out: Float64Array,
  outOff: number,
): boolean {
  if (catalog.aabbIsExact[idx] === 1) {
    const srcOff = idx * 6;
    for (let k = 0; k < 6; k += 1) out[outOff + k] = catalog.aabbs[srcOff + k];
    return true;
  }
  if (catalog.kind[idx] === 1) {
    const inst = catalog.instRefs[idx];
    if (!inst) return false;
    return exactInstancedBoundsScan(catalog.prototypes[inst.protoId].positions, inst.mat3, inst.origin, out, outOff);
  }
  const parts = catalog.flatParts[idx];
  if (!parts) return false;
  const geom = decodeFlatElementGeometry(parts);
  const acc = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  absorbF32WorldBounds(geom.positions, undefined, acc);
  if (acc[0] === Infinity || acc[1] === Infinity || acc[2] === Infinity) return false;
  for (let k = 0; k < 6; k += 1) out[outOff + k] = acc[k];
  return true;
}

/** Build a `ClashElementRef` from catalog index `i` (exact match to `clashObjectIdentity.toRef`). */
export function catalogElementRef(catalog: ClashCatalog, i: number): ClashElementRef {
  const mSlot = catalog.modelIdx[i];
  const ref: ClashElementRef = {
    key: catalog.keys[i],
    ref: catalog.refs[i],
    model: catalog.modelIds[mSlot],
    tag: catalog.tags[i],
    ...(catalog.names[i] !== undefined ? { name: catalog.names[i] } : {}),
  };
  if (catalog.ambiguousModelKeys.has(`${mSlot}\0${catalog.keys[i]}`)) {
    ref.keyAmbiguous = true;
  }
  return ref;
}

/** Shared table backing compact `ClashRuleCoverage` (closes Finding #11: ~6 MiB vs 81+ MiB). */
export interface SharedCoverageTable {
  readonly modelIds: readonly string[];
  readonly modelIdx: Uint16Array;
  readonly keys: readonly string[];
  readonly refs: Int32Array;
}

export function createCompactRuleCoverage(
  ruleId: string,
  table: SharedCoverageTable,
  groupA: Uint32Array,
  groupB: Uint32Array | null,
  fromMembersA: boolean,
  fromMembersB: boolean,
  candidatesExamined?: number,
): ClashRuleCoverage {
  const cov: ClashRuleCoverage = {
    rule: ruleId,
    matchedA: groupA.length,
    matchedB: groupB ? groupB.length : null,
    ...(candidatesExamined !== undefined ? { candidatesExamined } : {}),
    ...(fromMembersA ? { fromMembersA: true } : {}),
    ...(fromMembersB ? { fromMembersB: true } : {}),
  };

  let cachedKeysA: string[] | undefined;
  let cachedKeysB: string[] | null | undefined;
  let cachedElements: Array<{ model: string; key: string; ref: number }> | undefined;

  Object.defineProperty(cov, 'matchedKeysA', {
    enumerable: true,
    configurable: true,
    get() {
      if (!cachedKeysA) {
        const set = new Set<string>();
        for (let i = 0; i < groupA.length; i += 1) set.add(table.keys[groupA[i]]);
        cachedKeysA = [...set].sort();
      }
      return cachedKeysA;
    },
  });

  Object.defineProperty(cov, 'matchedKeysB', {
    enumerable: true,
    configurable: true,
    get() {
      if (cachedKeysB === undefined) {
        if (!groupB) {
          cachedKeysB = null;
        } else {
          const set = new Set<string>();
          for (let i = 0; i < groupB.length; i += 1) set.add(table.keys[groupB[i]]);
          cachedKeysB = [...set].sort();
        }
      }
      return cachedKeysB;
    },
  });

  Object.defineProperty(cov, 'matchedElements', {
    enumerable: true,
    configurable: true,
    get() {
      if (!cachedElements) {
        const seen = new Set<string>();
        const list: Array<{ model: string; key: string; ref: number }> = [];
        const add = (idxArr: Uint32Array) => {
          for (let i = 0; i < idxArr.length; i += 1) {
            const idx = idxArr[i];
            const m = table.modelIdx[idx];
            const r = table.refs[idx];
            const dedup = `${m}\0${r}`;
            if (seen.has(dedup)) continue;
            seen.add(dedup);
            list.push({ model: table.modelIds[m], key: table.keys[idx], ref: r });
          }
        };
        add(groupA);
        if (groupB) add(groupB);
        cachedElements = list;
      }
      return cachedElements;
    },
  });

  return cov;
}

/** Exact match to `@ifc-lite/clash/src/object-identity.ts::clashObjectIdentity().pairKey`. */
export function pairKeyForCatalog(catalog: ClashCatalog, i: number): string {
  const mSlot = catalog.modelIdx[i];
  const model = catalog.modelIds[mSlot];
  const key = catalog.keys[i];
  const repeated = catalog.ambiguousModelKeys.has(`${mSlot}\0${key}`);
  return repeated || model.startsWith('@') || /\s/.test(model) || key.startsWith('@') || /\s/.test(key)
    ? `@${JSON.stringify([model, key, repeated ? catalog.refs[i] : null])}`
    : `${model} ${key}`;
}

/** Exact match to `@ifc-lite/clash/src/object-identity.ts::clashPairId`. */
export function catalogClashPairId(rule: string, a: string, b: string): string {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return rule.startsWith('@') || /\s/.test(rule) || lo.startsWith('@') || hi.startsWith('@')
    ? `@${JSON.stringify([rule, lo, hi])}`
    : `${rule} ${lo} ${hi}`;
}

let yieldChannel: MessageChannel | null = null;
const yieldQueue: Array<() => void> = [];

/**
 * Yield to the browser event loop (paint, rAF, Cancel click) without hitting
 * Chromium/Firefox's 4 ms nested `setTimeout(0)` timer clamp.
 */
export function yieldSlice(): Promise<void> {
  if (typeof window !== 'undefined' && typeof MessageChannel !== 'undefined') {
    if (!yieldChannel) {
      yieldChannel = new MessageChannel();
      yieldChannel.port1.onmessage = () => {
        const next = yieldQueue.shift();
        next?.();
      };
    }
    return new Promise((resolve) => {
      yieldQueue.push(resolve);
      yieldChannel!.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}
