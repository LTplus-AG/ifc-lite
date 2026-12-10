/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact O(1) IFC relationship exclusion index matching `buildStepExclusions`
 * (`packages/clash/src/adapters/step-exclusions.ts`): avoids O(K^2) sibling pair
 * expansion, follows host -> opening -> filler even for empty openings, handles
 * repeated GlobalId aliasing, and yields <= 2 ms/slice via `addModelSliced`.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { makeExclusionSet, qualifiedKey, type ExclusionSet } from '@ifc-lite/clash';
import { yieldSlice } from './clash-catalog-geom';

const EXCL_SLICE_MS = 2;

interface ModelExclusionIndex {
  readonly modelId: string;
  readonly keysByRef: Map<number, string[]>;
  readonly voidFillEdges: Set<bigint>;
  readonly firstAggParent: Map<number, number>;
  readonly aggChildren: Map<number, Set<number>>;
  readonly aliasedRefsByKey: Map<string, number[]>;
}

function packEdge(a: number, b: number): bigint {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return (BigInt(lo >>> 0) << 32n) | BigInt(hi >>> 0);
}

interface BuildState {
  readonly voidFillEdges: Set<bigint>;
  readonly firstAggParent: Map<number, number>;
  readonly aggChildren: Map<number, Set<number>>;
  readonly firstRefByKey: Map<string, number>;
  readonly aliasedRefsByKey: Map<string, number[]>;
  readonly referencedRefs: Set<number>;
}

function createBuildState(): BuildState {
  return {
    voidFillEdges: new Set<bigint>(),
    firstAggParent: new Map<number, number>(),
    aggChildren: new Map<number, Set<number>>(),
    firstRefByKey: new Map<string, number>(),
    aliasedRefsByKey: new Map<string, number[]>(),
    referencedRefs: new Set<number>(),
  };
}

function processSurvivingRef(
  st: BuildState, expressId: number, keys: string[],
  rels: IfcDataStore['relationships'] | undefined,
  survivingKeysByLocalRef: Map<number, string[]>,
): void {
  for (let ki = 0; ki < keys.length; ki += 1) {
    const k = keys[ki];
    const first = st.firstRefByKey.get(k);
    if (first === undefined) {
      st.firstRefByKey.set(k, expressId);
    } else if (first !== expressId) {
      let list = st.aliasedRefsByKey.get(k);
      if (!list) {
        list = [first, expressId];
        st.aliasedRefsByKey.set(k, list);
      } else if (!list.includes(expressId)) {
        list.push(expressId);
      }
    }
  }
  if (!rels) return;

  const openings = rels.getRelated(expressId, RelationshipType.VoidsElement, 'forward');
  for (let oi = 0; oi < openings.length; oi += 1) {
    const openingId = openings[oi];
    if (survivingKeysByLocalRef.has(openingId)) {
      st.voidFillEdges.add(packEdge(expressId, openingId));
      st.referencedRefs.add(expressId);
      st.referencedRefs.add(openingId);
    }
    const fillers = rels.getRelated(openingId, RelationshipType.FillsElement, 'forward');
    for (let fi = 0; fi < fillers.length; fi += 1) {
      const fillerId = fillers[fi];
      if (survivingKeysByLocalRef.has(fillerId)) {
        st.voidFillEdges.add(packEdge(expressId, fillerId));
        st.referencedRefs.add(expressId);
        st.referencedRefs.add(fillerId);
      }
    }
  }

  const parents = rels.getRelated(expressId, RelationshipType.Aggregates, 'inverse');
  if (parents.length > 0) {
    const parentId = parents[0];
    st.firstAggParent.set(expressId, parentId);
    let surviving = st.aggChildren.get(parentId);
    if (!surviving) {
      const children = rels.getRelated(parentId, RelationshipType.Aggregates, 'forward');
      const set = new Set<number>();
      for (let ci = 0; ci < children.length; ci += 1) {
        if (survivingKeysByLocalRef.has(children[ci])) set.add(children[ci]);
      }
      if (set.size > 1) {
        st.aggChildren.set(parentId, set);
        surviving = set;
        for (const r of set) st.referencedRefs.add(r);
      }
    }
    if (surviving) st.referencedRefs.add(expressId);
  }
}

function finalizeModelIndex(
  modelId: string, st: BuildState, survivingKeysByLocalRef: Map<number, string[]>,
): ModelExclusionIndex {
  const keysByRef = new Map<number, string[]>();
  for (const r of st.referencedRefs) {
    const ks = survivingKeysByLocalRef.get(r);
    if (ks) keysByRef.set(r, ks);
  }
  return {
    modelId, keysByRef,
    voidFillEdges: st.voidFillEdges,
    firstAggParent: st.firstAggParent,
    aggChildren: st.aggChildren,
    aliasedRefsByKey: st.aliasedRefsByKey,
  };
}

export class CompactStepExclusions {
  private readonly byModel = new Map<string, ModelExclusionIndex>();
  private legacyCache: ExclusionSet | null = null;

  addModel(modelId: string, store: IfcDataStore, survivingKeysByLocalRef: Map<number, string[]>): void {
    const st = createBuildState();
    for (const [expressId, keys] of survivingKeysByLocalRef) {
      processSurvivingRef(st, expressId, keys, store.relationships, survivingKeysByLocalRef);
    }
    this.byModel.set(modelId, finalizeModelIndex(modelId, st, survivingKeysByLocalRef));
    this.legacyCache = null;
  }

  async addModelSliced(
    modelId: string, store: IfcDataStore,
    survivingKeysByLocalRef: Map<number, string[]>, signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    const st = createBuildState();
    let step = 0, sliceStart = performance.now();
    for (const [expressId, keys] of survivingKeysByLocalRef) {
      if ((step++ & 511) === 0 && performance.now() - sliceStart >= EXCL_SLICE_MS) {
        await yieldSlice();
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        sliceStart = performance.now();
      }
      processSurvivingRef(st, expressId, keys, store.relationships, survivingKeysByLocalRef);
    }
    this.byModel.set(modelId, finalizeModelIndex(modelId, st, survivingKeysByLocalRef));
    this.legacyCache = null;
  }

  private refsExcludedInModel(idx: ModelExclusionIndex, refA: number, refB: number): boolean {
    if (refA === refB) return false;
    if (idx.voidFillEdges.has(packEdge(refA, refB))) return true;
    const parentA = idx.firstAggParent.get(refA);
    if (parentA !== undefined && idx.aggChildren.get(parentA)?.has(refB)) return true;
    const parentB = idx.firstAggParent.get(refB);
    return parentB !== undefined && Boolean(idx.aggChildren.get(parentB)?.has(refA));
  }

  isExcluded(
    modelA: string, keyA: string, localRefA: number,
    modelB: string, keyB: string, localRefB: number,
  ): boolean {
    if (modelA !== modelB) return false;
    const idx = this.byModel.get(modelA);
    if (!idx) return false;
    const aliasA = idx.aliasedRefsByKey.get(keyA);
    const aliasB = idx.aliasedRefsByKey.get(keyB);
    if (!aliasA && !aliasB) return this.refsExcludedInModel(idx, localRefA, localRefB);
    const refsA = aliasA ?? [localRefA];
    const refsB = aliasB ?? [localRefB];
    for (let i = 0; i < refsA.length; i += 1) {
      for (let j = 0; j < refsB.length; j += 1) {
        if (this.refsExcludedInModel(idx, refsA[i], refsB[j])) return true;
      }
    }
    return false;
  }

  /** Lazily expand to legacy `ExclusionSet` only when requested by host run-document listeners. */
  toLegacyExclusionSet(): ExclusionSet {
    if (this.legacyCache) return this.legacyCache;
    const pairs: Array<[string, string]> = [];
    for (const idx of this.byModel.values()) {
      const addPair = (refA: number, refB: number): void => {
        const keysA = idx.keysByRef.get(refA);
        const keysB = idx.keysByRef.get(refB);
        if (!keysA || !keysB) return;
        for (const ka of keysA) {
          const qa = qualifiedKey(idx.modelId, ka);
          for (const kb of keysB) pairs.push([qa, qualifiedKey(idx.modelId, kb)]);
        }
      };
      for (const edge of idx.voidFillEdges) {
        addPair(Number(BigInt.asIntN(32, edge >> 32n)), Number(BigInt.asIntN(32, edge & 0xffff_ffffn)));
      }
      for (const [childRef, parentId] of idx.firstAggParent) {
        const siblings = idx.aggChildren.get(parentId);
        if (!siblings) continue;
        for (const sibRef of siblings) {
          if (sibRef !== childRef) addPair(childRef, sibRef);
        }
      }
    }
    this.legacyCache = makeExclusionSet(pairs);
    return this.legacyCache;
  }
}
