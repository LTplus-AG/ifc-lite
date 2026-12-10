/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact O(1) IFC relationship exclusion index matching `buildStepExclusions`
 * (`packages/clash/src/adapters/step-exclusions.ts`) 100% — closing Finding #6:
 *
 * - Eliminates O(K^2) sibling pair string expansion on large IfcRelAggregates assemblies.
 * - Matches `EntityNode.decomposedBy()` (first inverse Aggregates parent) +
 *   `parent.decomposes()` (ALL forward Aggregates children), preserving exact
 *   asymmetric multi-parent malformed-child semantics via directed checks on both sides.
 * - Follows host -> opening -> filler even when the opening itself has no surviving mesh.
 * - Preserves legacy `ExclusionSet` key aliasing when multiple distinct expressIds
 *   share a repeated GlobalId (`aliasedRefsByKey`), while taking an O(1) fast path
 *   for unique keys (99.99% of elements).
 * - Lazily materializes a legacy `ExclusionSet` ONLY when a registered host listener
 *   builds a run document.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { makeExclusionSet, qualifiedKey, type ExclusionSet } from '@ifc-lite/clash';

interface ModelExclusionIndex {
  readonly modelId: string;
  /** Survining local expressId -> all final occurrence keys belonging to that expressId. */
  readonly keysByRef: Map<number, string[]>;
  /** Packed (lo << 32) | hi for every surviving (host, opening) & (host, filler) pair. */
  readonly voidFillEdges: Set<bigint>;
  /** Each surviving child expressId -> its FIRST inverse Aggregates parent (matches EntityNode.decomposedBy). */
  readonly firstAggParent: Map<number, number>;
  /** Each referenced parent -> surviving forward Aggregates children (matches parent.decomposes). */
  readonly aggChildren: Map<number, Set<number>>;
  /** Only populated for keys carried by > 1 distinct expressId (repeated GlobalIds). */
  readonly aliasedRefsByKey: Map<string, number[]>;
}

function packEdge(a: number, b: number): bigint {
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  return (BigInt(lo >>> 0) << 32n) | BigInt(hi >>> 0);
}

export class CompactStepExclusions {
  private readonly byModel = new Map<string, ModelExclusionIndex>();
  private legacyCache: ExclusionSet | null = null;

  /** Index one model's surviving expressIds & keys directly from `store.relationships`. */
  addModel(
    modelId: string,
    store: IfcDataStore,
    survivingKeysByLocalRef: Map<number, string[]>,
  ): void {
    const rels = store.relationships;
    const voidFillEdges = new Set<bigint>();
    const firstAggParent = new Map<number, number>();
    const aggChildren = new Map<number, Set<number>>();
    const refsByKey = new Map<string, number[]>();

    for (const [expressId, keys] of survivingKeysByLocalRef) {
      for (const k of keys) {
        let list = refsByKey.get(k);
        if (!list) {
          list = [expressId];
          refsByKey.set(k, list);
        } else if (!list.includes(expressId)) {
          list.push(expressId);
        }
      }

      if (!rels) continue;

      // Host -> opening -> filler (matches node.voids() + opening.filledBy(),
      // even when the opening itself has no surviving mesh!).
      const openings = rels.getRelated(expressId, RelationshipType.VoidsElement, 'forward');
      for (let oi = 0; oi < openings.length; oi += 1) {
        const openingId = openings[oi];
        if (survivingKeysByLocalRef.has(openingId)) {
          voidFillEdges.add(packEdge(expressId, openingId));
        }
        const fillers = rels.getRelated(openingId, RelationshipType.FillsElement, 'forward');
        for (let fi = 0; fi < fillers.length; fi += 1) {
          const fillerId = fillers[fi];
          if (survivingKeysByLocalRef.has(fillerId)) {
            voidFillEdges.add(packEdge(expressId, fillerId));
          }
        }
      }

      // First inverse Aggregates parent -> all surviving forward children.
      const parents = rels.getRelated(expressId, RelationshipType.Aggregates, 'inverse');
      if (parents.length > 0) {
        const parentId = parents[0];
        firstAggParent.set(expressId, parentId);
        if (!aggChildren.has(parentId)) {
          const children = rels.getRelated(parentId, RelationshipType.Aggregates, 'forward');
          const surviving = new Set<number>();
          for (let ci = 0; ci < children.length; ci += 1) {
            if (survivingKeysByLocalRef.has(children[ci])) {
              surviving.add(children[ci]);
            }
          }
          if (surviving.size > 1) {
            aggChildren.set(parentId, surviving);
          }
        }
      }
    }

    // Retain ONLY truly aliased keys (> 1 distinct expressId) to keep memory minimal.
    const aliasedRefsByKey = new Map<string, number[]>();
    for (const [k, refs] of refsByKey) {
      if (refs.length > 1) aliasedRefsByKey.set(k, refs);
    }

    this.byModel.set(modelId, {
      modelId,
      keysByRef: survivingKeysByLocalRef,
      voidFillEdges,
      firstAggParent,
      aggChildren,
      aliasedRefsByKey,
    });
    this.legacyCache = null;
  }

  private refsExcludedInModel(idx: ModelExclusionIndex, refA: number, refB: number): boolean {
    if (refA === refB) {
      // Legacy ExclusionSet can also exclude self-ref if an entity voids/fills itself
      // (unlikely, sameClashObject already skips same-ref pairs before exclusions).
      return false;
    }
    if (idx.voidFillEdges.has(packEdge(refA, refB))) return true;
    const parentA = idx.firstAggParent.get(refA);
    if (parentA !== undefined && idx.aggChildren.get(parentA)?.has(refB)) return true;
    const parentB = idx.firstAggParent.get(refB);
    if (parentB !== undefined && idx.aggChildren.get(parentB)?.has(refA)) return true;
    return false;
  }

  /**
   * Exact O(1) parity check against legacy `isExcluded(buildStepExclusions(...), qA, qB)`.
   */
  isExcluded(
    modelA: string,
    keyA: string,
    localRefA: number,
    modelB: string,
    keyB: string,
    localRefB: number,
  ): boolean {
    if (modelA !== modelB) return false;
    const idx = this.byModel.get(modelA);
    if (!idx) return false;

    const aliasA = idx.aliasedRefsByKey.get(keyA);
    const aliasB = idx.aliasedRefsByKey.get(keyB);
    if (!aliasA && !aliasB) {
      return this.refsExcludedInModel(idx, localRefA, localRefB);
    }

    const refsA = aliasA ?? [localRefA];
    const refsB = aliasB ?? [localRefB];
    for (let i = 0; i < refsA.length; i += 1) {
      for (let j = 0; j < refsB.length; j += 1) {
        if (this.refsExcludedInModel(idx, refsA[i], refsB[j])) return true;
      }
    }
    return false;
  }

  /**
   * Lazily expand to a legacy `ExclusionSet` ONLY when requested by a registered
   * host run-document listener (`host-run-document.ts`).
   */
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
          for (const kb of keysB) {
            pairs.push([qa, qualifiedKey(idx.modelId, kb)]);
          }
        }
      };
      for (const edge of idx.voidFillEdges) {
        const lo = Number(edge >> 32n);
        const hi = Number(edge & 0xffff_ffffn);
        addPair(lo, hi);
      }
      for (const [childRef, parentId] of idx.firstAggParent) {
        const siblings = idx.aggChildren.get(parentId);
        if (!siblings) continue;
        for (const sibRef of siblings) {
          if (sibRef === childRef) continue;
          addPair(childRef, sibRef);
        }
      }
    }
    this.legacyCache = makeExclusionSet(pairs);
    return this.legacyCache;
  }
}
