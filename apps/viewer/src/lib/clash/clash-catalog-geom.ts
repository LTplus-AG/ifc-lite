/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Geometry decoding, exact AABB helpers, element ref builders, and compact
 * shared-table `ClashRuleCoverage` for {@link ClashCatalog}.
 */

import {
  absorbCompactExactBounds,
  decodeCompactPositionsIndices,
  decodeCompactPositionsIndicesInto,
  type CompactDecodeArena,
} from '@ifc-lite/geometry/compact-shell';
import type { CompactRef } from '@ifc-lite/geometry/compact';
import type { MeshData } from '@ifc-lite/geometry';
import type { ClashElementRef, ClashRuleCoverage } from '@ifc-lite/clash';
import type { ClashFederationIdentity } from './federation-identity';
import type { CompactStepExclusions } from './clash-compact-exclusions';
import {
  absorbF32WorldBounds,
  exactInstancedBoundsScan,
  tryExactIdentityInstancedBounds,
} from './clash-interval-bounds';

export interface FlatPartRef {
  readonly mesh: MeshData;
  readonly placedOrigin: readonly [number, number, number];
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
  /** Conservative outward (or exact when `aabbIsExact[i] === 1`) bounds (f64, 6 per element). */
  readonly aabbs: Float64Array;
  /** 1 when `aabbs[e*6..e*6+6]` is already exact, 0 when conservatively outward-rounded. */
  readonly aabbIsExact: Uint8Array;
  /** Triangle count per element (used by PoolMemoryBudget before packing). */
  readonly approxTris: Uint32Array;
  /** 0 = flat (index into flatParts), 1 = instanced (index via instSlotOfElem). */
  readonly kind: Uint8Array;
  readonly flatParts: (FlatPartRef[] | undefined)[];
  /** Packed instanced occurrence tables (68 B/instance vs ~900 B JS object). */
  readonly instSlotOfElem: Int32Array;
  readonly instProtoIds: Uint32Array;
  readonly instMat3: Float32Array;
  readonly instOrigins: Float64Array;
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
      return decodeCompactPositionsIndices(mesh.compact as CompactRef, mesh.compact.origin ?? ([0, 0, 0] as const), placedOrigin);
    }
    const apply = placedOrigin[0] !== 0 || placedOrigin[1] !== 0 || placedOrigin[2] !== 0;
    if (!apply) return { positions: mesh.positions, indices: mesh.indices };
  }
  const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
  appendFlatElementToArena(parts, arena);
  return { positions: arena.positions.slice(0, arena.posLen), indices: arena.indices.slice(0, arena.idxLen) };
}

/**
 * Append ONE flat element (1+ compact or f32 sub-meshes) directly into a reusable
 * `CompactDecodeArena` with zero per-mesh `Float32Array`/`Uint32Array` allocations.
 */
export function appendFlatElementToArena(
  parts: readonly FlatPartRef[],
  arena: CompactDecodeArena,
): { posStart: number; posLen: number; idxStart: number; idxLen: number } {
  const posStart = arena.posLen;
  const idxStart = arena.idxLen;
  let vertBase = 0;
  for (let p = 0; p < parts.length; p += 1) {
    const { mesh, placedOrigin } = parts[p];
    if (mesh.compact) {
      vertBase += decodeCompactPositionsIndicesInto(mesh.compact as CompactRef, mesh.compact.origin ?? ([0, 0, 0] as const), placedOrigin, arena, vertBase);
      continue;
    }
    const srcPos = mesh.positions, srcIdx = mesh.indices;
    if (arena.positions.length < arena.posLen + srcPos.length) {
      const next = new Float32Array(Math.max(arena.posLen + srcPos.length, arena.positions.length * 2, 65536));
      if (arena.posLen > 0) next.set(arena.positions.subarray(0, arena.posLen));
      arena.positions = next;
    }
    if (arena.indices.length < arena.idxLen + srcIdx.length) {
      const next = new Uint32Array(Math.max(arena.idxLen + srcIdx.length, arena.indices.length * 2, 65536));
      if (arena.idxLen > 0) next.set(arena.indices.subarray(0, arena.idxLen));
      arena.indices = next;
    }
    const pOff = arena.posLen, iOff = arena.idxLen;
    if (placedOrigin[0] === 0 && placedOrigin[1] === 0 && placedOrigin[2] === 0) {
      arena.positions.set(srcPos, pOff);
    } else {
      const ox = placedOrigin[0], oy = placedOrigin[1], oz = placedOrigin[2];
      for (let i = 0; i + 2 < srcPos.length; i += 3) {
        arena.positions[pOff + i] = srcPos[i] + ox;
        arena.positions[pOff + i + 1] = srcPos[i + 1] + oy;
        arena.positions[pOff + i + 2] = srcPos[i + 2] + oz;
      }
    }
    if (vertBase === 0) arena.indices.set(srcIdx, iOff);
    else for (let i = 0; i < srcIdx.length; i += 1) arena.indices[iOff + i] = srcIdx[i] + vertBase;
    arena.posLen += srcPos.length;
    arena.idxLen += srcIdx.length;
    vertBase += Math.floor(srcPos.length / 3);
  }
  return { posStart, posLen: arena.posLen - posStart, idxStart, idxLen: arena.idxLen - idxStart };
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
  const slot = catalog.instSlotOfElem[idx];
  if (slot < 0) return { positions: new Float32Array(0), indices: new Uint32Array(0) };
  const proto = catalog.prototypes[catalog.instProtoIds[slot]];
  const src = proto.positions;
  const out = new Float32Array(src.length);
  const mOff = slot * 9;
  const oOff = slot * 3;
  const m0 = catalog.instMat3[mOff], m1 = catalog.instMat3[mOff + 1], m2 = catalog.instMat3[mOff + 2];
  const m4 = catalog.instMat3[mOff + 3], m5 = catalog.instMat3[mOff + 4], m6 = catalog.instMat3[mOff + 5];
  const m8 = catalog.instMat3[mOff + 6], m9 = catalog.instMat3[mOff + 7], m10 = catalog.instMat3[mOff + 8];
  const ox = catalog.instOrigins[oOff], oy = catalog.instOrigins[oOff + 1], oz = catalog.instOrigins[oOff + 2];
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

const EXACT_AABB_SCRATCH = new Float64Array(6);

/** Compute exact world-space f64 AABB for element `idx` (zero-alloc for compact & identity instances). */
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
    const slot = catalog.instSlotOfElem[idx];
    if (slot < 0) return false;
    const proto = catalog.prototypes[catalog.instProtoIds[slot]];
    const mat3 = catalog.instMat3.subarray(slot * 9, slot * 9 + 9);
    const oOff = slot * 3;
    const origin: [number, number, number] = [
      catalog.instOrigins[oOff], catalog.instOrigins[oOff + 1], catalog.instOrigins[oOff + 2],
    ];
    if (tryExactIdentityInstancedBounds(proto.localMin, proto.localMax, proto.allFinite, mat3, origin, out, outOff)) {
      return true;
    }
    return exactInstancedBoundsScan(proto.positions, mat3, origin, out, outOff);
  }
  const parts = catalog.flatParts[idx];
  if (!parts) return false;
  EXACT_AABB_SCRATCH[0] = Infinity; EXACT_AABB_SCRATCH[1] = Infinity; EXACT_AABB_SCRATCH[2] = Infinity;
  EXACT_AABB_SCRATCH[3] = -Infinity; EXACT_AABB_SCRATCH[4] = -Infinity; EXACT_AABB_SCRATCH[5] = -Infinity;
  for (let p = 0; p < parts.length; p += 1) {
    const { mesh, placedOrigin } = parts[p];
    if (mesh.compact) {
      const cRef = mesh.compact as CompactRef;
      absorbCompactExactBounds(cRef, cRef.origin ?? ([0, 0, 0] as const), placedOrigin, EXACT_AABB_SCRATCH);
    } else {
      absorbF32WorldBounds(mesh.positions, placedOrigin, EXACT_AABB_SCRATCH);
    }
  }
  if (EXACT_AABB_SCRATCH[0] === Infinity || EXACT_AABB_SCRATCH[1] === Infinity || EXACT_AABB_SCRATCH[2] === Infinity) {
    return false;
  }
  for (let k = 0; k < 6; k += 1) out[outOff + k] = EXACT_AABB_SCRATCH[k];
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
