/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact O(1) IFC relationship exclusion index matching `buildStepExclusions`
 * (`packages/clash/src/adapters/step-exclusions.ts`): avoids O(K^2) sibling pair
 * expansion and O(A^2) alias scans, follows host -> opening -> filler even for
 * unmeshed openings, mirrors `EntityNode.decomposedBy()` first-parent aggregate
 * symmetry, preserves repeated-GlobalId aliasing, and yields <= 2 ms/slice.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { makeExclusionSet, qualifiedKey, type ExclusionSet } from '@ifc-lite/clash';
import { yieldSlice } from './clash-catalog-geom';

const EXCL_SLICE_MS = 2;
const MULTI_REF = -Infinity;

interface ModelExclusionIndex {
  readonly modelId: string;
  readonly keysByRef: Map<number, string[]>;
  readonly voidFillEdges: Set<bigint>;
  readonly voidFillKeyEdges: Set<string>;
  readonly firstAggParent: Map<number, number>;
  readonly aggChildren: Map<number, Set<number>>;
  /** Key -> (parentId -> sole local ref or MULTI_REF if >= 2 distinct refs carry that key). */
  readonly aggFirstByKey: Map<string, Map<number, number>>;
  readonly aggMemberByKey: Map<string, Map<number, number>>;
}

function packEdge(a: number, b: number): bigint {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return (BigInt(lo >>> 0) << 32n) | BigInt(hi >>> 0);
}

function packKeyEdge(a: string, b: string): string {
  return a <= b ? `${a.length}:${a}:${b}` : `${b.length}:${b}:${a}`;
}

function recordParentKey(map: Map<string, Map<number, number>>, key: string, parentId: number, ref: number): void {
  let byParent = map.get(key);
  if (!byParent) { byParent = new Map(); map.set(key, byParent); }
  const prev = byParent.get(parentId);
  if (prev === undefined) byParent.set(parentId, ref);
  else if (prev !== ref) byParent.set(parentId, MULTI_REF);
}

function parentsHaveDistinctPair(
  firstMap: Map<number, number> | undefined, memberMap: Map<number, number> | undefined,
): boolean {
  if (!firstMap || !memberMap) return false;
  const iterFirst = firstMap.size <= memberMap.size;
  for (const [parentId, val] of iterFirst ? firstMap : memberMap) {
    const other = (iterFirst ? memberMap : firstMap).get(parentId);
    if (other !== undefined && (val === MULTI_REF || other === MULTI_REF || val !== other)) return true;
  }
  return false;
}

interface BuildState {
  readonly voidFillEdges: Set<bigint>;
  readonly firstAggParent: Map<number, number>;
  readonly aggChildren: Map<number, Set<number>>;
  readonly referencedRefs: Set<number>;
}

const createBuildState = (): BuildState => ({
  voidFillEdges: new Set(), firstAggParent: new Map(), aggChildren: new Map(), referencedRefs: new Set(),
});

function processSurvivingRef(
  st: BuildState, expressId: number,
  rels: IfcDataStore['relationships'] | undefined,
  survivingKeysByLocalRef: Map<number, string[]>,
): void {
  if (!rels) return;
  const openings = rels.getRelated(expressId, RelationshipType.VoidsElement, 'forward');
  for (let oi = 0; oi < openings.length; oi += 1) {
    const openingId = openings[oi];
    if (survivingKeysByLocalRef.has(openingId)) {
      st.voidFillEdges.add(packEdge(expressId, openingId));
      st.referencedRefs.add(expressId); st.referencedRefs.add(openingId);
    }
    const fillers = rels.getRelated(openingId, RelationshipType.FillsElement, 'forward');
    for (let fi = 0; fi < fillers.length; fi += 1) {
      const fillerId = fillers[fi];
      if (survivingKeysByLocalRef.has(fillerId)) {
        st.voidFillEdges.add(packEdge(expressId, fillerId));
        st.referencedRefs.add(expressId); st.referencedRefs.add(fillerId);
      }
    }
  }
  // Matches `buildStepExclusions` (`EntityNode.decomposedBy()` reads the first inverse Aggregates parent).
  const parents = rels.getRelated(expressId, RelationshipType.Aggregates, 'inverse');
  if (parents.length > 0) {
    const parentId = parents[0];
    st.firstAggParent.set(expressId, parentId);
    let surviving = st.aggChildren.get(parentId);
    if (!surviving) {
      const children = rels.getRelated(parentId, RelationshipType.Aggregates, 'forward');
      const set = new Set<number>();
      for (let ci = 0; ci < children.length; ci += 1) if (survivingKeysByLocalRef.has(children[ci])) set.add(children[ci]);
      if (set.size > 1) { st.aggChildren.set(parentId, set); surviving = set; for (const r of set) st.referencedRefs.add(r); }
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

  const voidFillKeyEdges = new Set<string>();
  for (const edge of st.voidFillEdges) {
    const rA = Number(BigInt.asIntN(32, edge >> 32n));
    const rB = Number(BigInt.asIntN(32, edge & 0xffff_ffffn));
    const ksA = keysByRef.get(rA), ksB = keysByRef.get(rB);
    if (!ksA || !ksB) continue;
    for (let i = 0; i < ksA.length; i += 1) {
      for (let j = 0; j < ksB.length; j += 1) voidFillKeyEdges.add(packKeyEdge(ksA[i], ksB[j]));
    }
  }

  const aggFirstByKey = new Map<string, Map<number, number>>();
  const aggMemberByKey = new Map<string, Map<number, number>>();
  for (const [parentId, children] of st.aggChildren) {
    for (const r of children) {
      const ks = keysByRef.get(r);
      if (!ks) continue;
      const isFirst = st.firstAggParent.get(r) === parentId;
      for (let i = 0; i < ks.length; i += 1) {
        recordParentKey(aggMemberByKey, ks[i], parentId, r);
        if (isFirst) recordParentKey(aggFirstByKey, ks[i], parentId, r);
      }
    }
  }

  return {
    modelId, keysByRef, voidFillEdges: st.voidFillEdges, voidFillKeyEdges,
    firstAggParent: st.firstAggParent, aggChildren: st.aggChildren,
    aggFirstByKey, aggMemberByKey,
  };
}

export class CompactStepExclusions {
  private readonly byModel = new Map<string, ModelExclusionIndex>();
  private legacyCache: ExclusionSet | null = null;

  addModel(modelId: string, store: IfcDataStore, survivingKeysByLocalRef: Map<number, string[]>): void {
    const st = createBuildState();
    for (const expressId of survivingKeysByLocalRef.keys()) {
      processSurvivingRef(st, expressId, store.relationships, survivingKeysByLocalRef);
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
    for (const expressId of survivingKeysByLocalRef.keys()) {
      if ((step++ & 511) === 0 && performance.now() - sliceStart >= EXCL_SLICE_MS) {
        await yieldSlice();
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        sliceStart = performance.now();
      }
      processSurvivingRef(st, expressId, store.relationships, survivingKeysByLocalRef);
    }
    this.byModel.set(modelId, finalizeModelIndex(modelId, st, survivingKeysByLocalRef));
    this.legacyCache = null;
  }

  isExcluded(
    modelA: string, keyA: string, _localRefA: number,
    modelB: string, keyB: string, _localRefB: number,
  ): boolean {
    if (modelA !== modelB) return false;
    const idx = this.byModel.get(modelA);
    if (!idx) return false;
    if (idx.voidFillKeyEdges.size > 0 && idx.voidFillKeyEdges.has(packKeyEdge(keyA, keyB))) return true;
    if (parentsHaveDistinctPair(idx.aggFirstByKey.get(keyA), idx.aggMemberByKey.get(keyB))) return true;
    return keyA !== keyB && parentsHaveDistinctPair(idx.aggFirstByKey.get(keyB), idx.aggMemberByKey.get(keyA));
  }

  /** Lazily expand to legacy `ExclusionSet` only when requested by host run-document listeners. */
  toLegacyExclusionSet(): ExclusionSet {
    if (this.legacyCache) return this.legacyCache;
    const pairs: Array<[string, string]> = [];
    for (const idx of this.byModel.values()) {
      const addPair = (refA: number, refB: number): void => {
        const keysA = idx.keysByRef.get(refA), keysB = idx.keysByRef.get(refB);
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
