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
  /** Key -> (edgeId -> side mask: 1 = side A, 2 = side B, 3 = both). */
  readonly voidFillByKey: Map<string, Map<number, number>>;
  readonly voidSelfKeys: Set<string>;
  readonly firstAggParent: Map<number, number>;
  readonly aggChildren: Map<number, Set<number>>;
  /** Key -> (parentId -> sole local ref or MULTI_REF if >= 2 distinct refs share the key). */
  readonly aggFirstByKey: Map<string, Map<number, number>>;
  readonly aggMemberByKey: Map<string, Map<number, number>>;
}

const packEdge = (a: number, b: number): bigint =>
  (BigInt((a < b ? a : b) >>> 0) << 32n) | BigInt((a < b ? b : a) >>> 0);

const bothSides = (x: number, y: number): boolean => (x | y) === 3;
const distinctRefs = (x: number, y: number): boolean => x === MULTI_REF || y === MULTI_REF || x !== y;

function mapsMatch(
  a: Map<number, number> | undefined, b: Map<number, number> | undefined,
  pred: (x: number, y: number) => boolean,
): boolean {
  if (!a || !b) return false;
  const small = a.size <= b.size ? a : b, big = small === a ? b : a;
  for (const [k, v] of small) {
    const o = big.get(k);
    if (o !== undefined && pred(v, o)) return true;
  }
  return false;
}

function recordVoidEdgeKey(
  byKey: Map<string, Map<number, number>>, selfKeys: Set<string>,
  key: string, edgeId: number, sideBit: number,
): void {
  let byEdge = byKey.get(key);
  if (!byEdge) { byEdge = new Map(); byKey.set(key, byEdge); }
  const next = (byEdge.get(edgeId) ?? 0) | sideBit;
  byEdge.set(edgeId, next);
  if (next === 3) selfKeys.add(key);
}

function recordParentKey(map: Map<string, Map<number, number>>, key: string, parentId: number, ref: number): void {
  let byParent = map.get(key);
  if (!byParent) { byParent = new Map(); map.set(key, byParent); }
  const prev = byParent.get(parentId);
  if (prev === undefined) byParent.set(parentId, ref);
  else if (prev !== ref) byParent.set(parentId, MULTI_REF);
}

function* buildModelIndexSteps(
  modelId: string, store: IfcDataStore, survivingKeysByLocalRef: Map<number, string[]>,
): Generator<void, ModelExclusionIndex, void> {
  const voidFillEdges = new Set<bigint>(), referencedRefs = new Set<number>();
  const firstAggParent = new Map<number, number>(), aggChildren = new Map<number, Set<number>>();
  const rels = store.relationships;
  let step = 0;

  if (rels) {
    for (const expressId of survivingKeysByLocalRef.keys()) {
      if ((step++ & 511) === 0) yield;
      const openings = rels.getRelated(expressId, RelationshipType.VoidsElement, 'forward');
      for (let oi = 0; oi < openings.length; oi += 1) {
        const openingId = openings[oi];
        if (survivingKeysByLocalRef.has(openingId)) {
          voidFillEdges.add(packEdge(expressId, openingId));
          referencedRefs.add(expressId); referencedRefs.add(openingId);
        }
        const fillers = rels.getRelated(openingId, RelationshipType.FillsElement, 'forward');
        for (let fi = 0; fi < fillers.length; fi += 1) {
          const fillerId = fillers[fi];
          if (survivingKeysByLocalRef.has(fillerId)) {
            voidFillEdges.add(packEdge(expressId, fillerId));
            referencedRefs.add(expressId); referencedRefs.add(fillerId);
          }
        }
      }
      // Matches `buildStepExclusions` (`EntityNode.decomposedBy()` reads the first inverse Aggregates parent).
      const parents = rels.getRelated(expressId, RelationshipType.Aggregates, 'inverse');
      if (parents.length > 0) {
        const parentId = parents[0];
        firstAggParent.set(expressId, parentId);
        let surviving = aggChildren.get(parentId);
        if (!surviving) {
          const children = rels.getRelated(parentId, RelationshipType.Aggregates, 'forward');
          const set = new Set<number>();
          for (let ci = 0; ci < children.length; ci += 1) if (survivingKeysByLocalRef.has(children[ci])) set.add(children[ci]);
          if (set.size > 1) { aggChildren.set(parentId, set); surviving = set; for (const r of set) referencedRefs.add(r); }
        }
        if (surviving) referencedRefs.add(expressId);
      }
    }
  }

  const keysByRef = new Map<number, string[]>();
  for (const r of referencedRefs) {
    if ((step++ & 511) === 0) yield;
    const ks = survivingKeysByLocalRef.get(r);
    if (ks) keysByRef.set(r, ks);
  }
  const voidFillByKey = new Map<string, Map<number, number>>(), voidSelfKeys = new Set<string>();
  let edgeId = 0;
  for (const edge of voidFillEdges) {
    const ksA = keysByRef.get(Number(BigInt.asIntN(32, edge >> 32n)));
    const ksB = keysByRef.get(Number(BigInt.asIntN(32, edge & 0xffff_ffffn)));
    if (!ksA || !ksB) continue;
    const id = edgeId++;
    for (let i = 0; i < ksA.length; i += 1) {
      if ((step++ & 511) === 0) yield;
      recordVoidEdgeKey(voidFillByKey, voidSelfKeys, ksA[i], id, 1);
    }
    for (let j = 0; j < ksB.length; j += 1) {
      if ((step++ & 511) === 0) yield;
      recordVoidEdgeKey(voidFillByKey, voidSelfKeys, ksB[j], id, 2);
    }
  }
  const aggFirstByKey = new Map<string, Map<number, number>>(), aggMemberByKey = new Map<string, Map<number, number>>();
  for (const [parentId, children] of aggChildren) {
    for (const r of children) {
      const ks = keysByRef.get(r);
      if (!ks) continue;
      const isFirst = firstAggParent.get(r) === parentId;
      for (let i = 0; i < ks.length; i += 1) {
        if ((step++ & 511) === 0) yield;
        recordParentKey(aggMemberByKey, ks[i], parentId, r);
        if (isFirst) recordParentKey(aggFirstByKey, ks[i], parentId, r);
      }
    }
  }
  return {
    modelId, keysByRef, voidFillEdges, voidFillByKey, voidSelfKeys,
    firstAggParent, aggChildren, aggFirstByKey, aggMemberByKey,
  };
}

export class CompactStepExclusions {
  private readonly byModel = new Map<string, ModelExclusionIndex>();
  private legacyCache: ExclusionSet | null = null;

  addModel(modelId: string, store: IfcDataStore, survivingKeysByLocalRef: Map<number, string[]>): void {
    const gen = buildModelIndexSteps(modelId, store, survivingKeysByLocalRef);
    let next = gen.next();
    while (!next.done) next = gen.next();
    this.byModel.set(modelId, next.value);
    this.legacyCache = null;
  }

  async addModelSliced(
    modelId: string, store: IfcDataStore,
    survivingKeysByLocalRef: Map<number, string[]>, signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    const gen = buildModelIndexSteps(modelId, store, survivingKeysByLocalRef);
    let sliceStart = performance.now(), next = gen.next();
    while (!next.done) {
      if (performance.now() - sliceStart >= EXCL_SLICE_MS) {
        await yieldSlice();
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        sliceStart = performance.now();
      }
      next = gen.next();
    }
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    this.byModel.set(modelId, next.value);
    this.legacyCache = null;
  }

  isExcluded(
    modelA: string, keyA: string, _localRefA: number,
    modelB: string, keyB: string, _localRefB: number,
  ): boolean {
    if (modelA !== modelB) return false;
    const idx = this.byModel.get(modelA);
    if (!idx) return false;
    if (keyA === keyB) {
      return idx.voidSelfKeys.has(keyA)
        || mapsMatch(idx.aggFirstByKey.get(keyA), idx.aggMemberByKey.get(keyA), distinctRefs);
    }
    return mapsMatch(idx.voidFillByKey.get(keyA), idx.voidFillByKey.get(keyB), bothSides)
      || mapsMatch(idx.aggFirstByKey.get(keyA), idx.aggMemberByKey.get(keyB), distinctRefs)
      || mapsMatch(idx.aggFirstByKey.get(keyB), idx.aggMemberByKey.get(keyA), distinctRefs);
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
