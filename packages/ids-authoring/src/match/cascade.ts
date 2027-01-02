/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The node matcher shared by re-identification and the semantic diff
 * (02-document-model-and-ops.md §2 and §6: "shared with diff").
 *
 * Within one Studio lineage (two revisions of one document) nodes match by
 * node id only. Otherwise specifications match by, in order: the same
 * non-empty `identifier`;
 * the same name and applicability signature; then the best similarity over
 * name tokens and facet signatures above a threshold. Facets match within a
 * section by: identical content; the same
 * type and key (pset + property, entity name, …); then key similarity.
 * Every step is one-to-one and greedy by score.
 */

import type { IDSConstraint, IDSFacet, IDSSpecification } from '@ifc-lite/ids';
import { similarity } from '../gate/rank.js';

export type MatchStep = 'nodeId' | 'identifier' | 'signature' | 'similarity';
export type FacetMatchStep = 'nodeId' | 'exact' | 'key' | 'similar';

/** Default minimum similarity for the last cascade step (0..1). */
export const DEFAULT_MATCH_THRESHOLD = 0.55;

function constraintKey(c: IDSConstraint | undefined): string {
  if (!c) return '';
  switch (c.type) {
    case 'simpleValue':
      return c.value.toUpperCase();
    case 'enumeration':
      return [...c.values].sort().join('|').toUpperCase();
    case 'pattern':
      return `/${c.pattern}/`;
    case 'bounds':
      return 'bounds';
  }
}

/** What a facet is "about": stable across value edits. */
function facetKey(f: IDSFacet): string {
  switch (f.type) {
    case 'entity':
      return `entity:${constraintKey(f.name)}`;
    case 'attribute':
      return `attribute:${constraintKey(f.name)}`;
    case 'property':
      return `property:${constraintKey(f.propertySet)}.${constraintKey(f.baseName)}`;
    case 'classification':
      return `classification:${constraintKey(f.system)}`;
    case 'material':
      return 'material';
    case 'partOf':
      return `partOf:${f.relation}:${constraintKey(f.entity?.name)}`;
  }
}

/** Canonical JSON-like rendering: sorted keys, `undefined` dropped. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function applicabilitySignature(s: IDSSpecification): string {
  return s.applicability.facets.map(canonical).sort().join(';');
}

function specSignatureKey(s: IDSSpecification): string {
  return `${s.name.length}:${s.name}:${applicabilitySignature(s)}`;
}

function facetKeySet(s: IDSSpecification): Set<string> {
  const out = new Set<string>();
  for (const f of s.applicability.facets) out.add(facetKey(f));
  for (const r of s.requirements) out.add(facetKey(r.facet));
  return out;
}

function jaccardSets(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size && !b.size) return 1;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Result of a cascade: next index → matched previous index and the step that matched it. */
export interface Pairing<S extends string> {
  pairs: Map<number, { prev: number; by: S }>;
  usedPrev: Set<number>;
}

/**
 * Exact-key one-to-one matching in O(P + N) for unique keys, preserving the
 * exact greedy tie-breaking (`|p - n|`, then `n`, then `p`) within any
 * duplicate-key bucket. Items whose key is `undefined` never match.
 */
function matchByKey<A, B, S extends string>(
  prev: readonly A[],
  next: readonly B[],
  by: S,
  keyA: (a: A, p: number) => string | undefined,
  keyB: (b: B, n: number) => string | undefined,
  pairs: Map<number, { prev: number; by: S }>,
  usedPrev: Set<number>,
): void {
  if (usedPrev.size === prev.length || pairs.size === next.length) return;
  const prevByKey = new Map<string, number[]>();
  for (let p = 0; p < prev.length; p++) {
    if (usedPrev.has(p)) continue;
    const k = keyA(prev[p], p);
    if (k === undefined) continue;
    const bucket = prevByKey.get(k);
    if (bucket) bucket.push(p);
    else prevByKey.set(k, [p]);
  }
  if (prevByKey.size === 0) return;
  const nextByKey = new Map<string, number[]>();
  for (let n = 0; n < next.length; n++) {
    if (pairs.has(n)) continue;
    const k = keyB(next[n], n);
    if (k === undefined || !prevByKey.has(k)) continue;
    const bucket = nextByKey.get(k);
    if (bucket) bucket.push(n);
    else nextByKey.set(k, [n]);
  }
  for (const [k, nBucket] of nextByKey) {
    const pBucket = prevByKey.get(k);
    if (!pBucket) continue;
    if (pBucket.length === 1 && nBucket.length === 1) {
      pairs.set(nBucket[0], { prev: pBucket[0], by });
      usedPrev.add(pBucket[0]);
      continue;
    }
    if (nBucket.length === 1) {
      const n = nBucket[0];
      let bestP = pBucket[0];
      let bestDist = Math.abs(bestP - n);
      for (let i = 1; i < pBucket.length; i++) {
        const p = pBucket[i];
        const d = Math.abs(p - n);
        if (d < bestDist) {
          bestDist = d;
          bestP = p;
        }
      }
      pairs.set(n, { prev: bestP, by });
      usedPrev.add(bestP);
      continue;
    }
    if (pBucket.length === 1) {
      const p = pBucket[0];
      let bestN = nBucket[0];
      let bestDist = Math.abs(p - bestN);
      for (let i = 1; i < nBucket.length; i++) {
        const n = nBucket[i];
        const d = Math.abs(p - n);
        if (d < bestDist) {
          bestDist = d;
          bestN = n;
        }
      }
      pairs.set(bestN, { prev: p, by });
      usedPrev.add(p);
      continue;
    }
    const candidates: { p: number; n: number }[] = [];
    for (const n of nBucket) {
      for (const p of pBucket) candidates.push({ p, n });
    }
    candidates.sort((x, y) => Math.abs(x.p - x.n) - Math.abs(y.p - y.n) || x.n - y.n || x.p - y.p);
    for (const c of candidates) {
      if (pairs.has(c.n) || usedPrev.has(c.p)) continue;
      pairs.set(c.n, { prev: c.p, by });
      usedPrev.add(c.p);
    }
  }
}

function assignScored<S extends string>(
  candidates: { p: number; n: number; s: number }[],
  by: S,
  pairs: Map<number, { prev: number; by: S }>,
  usedPrev: Set<number>,
): void {
  // Best score first; ties keep document order (stable for duplicates).
  candidates.sort((x, y) => y.s - x.s || Math.abs(x.p - x.n) - Math.abs(y.p - y.n) || x.n - y.n || x.p - y.p);
  for (const c of candidates) {
    if (pairs.has(c.n) || usedPrev.has(c.p)) continue;
    pairs.set(c.n, { prev: c.p, by });
    usedPrev.add(c.p);
  }
}

export interface MatchOptions {
  /** Minimum similarity for the last cascade step (0..1). */
  threshold?: number;
  /** Match identical `id`s first (both sides share one Studio lineage). */
  byNodeId?: boolean;
}

/** Pair specifications of `next` with those of `prev`. */
export function matchSpecs(
  prev: readonly IDSSpecification[],
  next: readonly IDSSpecification[],
  options: MatchOptions = {},
): Pairing<MatchStep> {
  const pairs = new Map<number, { prev: number; by: MatchStep }>();
  const usedPrev = new Set<number>();
  // Within one lineage node ids are the truth: a node with a new id is a
  // new node, even when it resembles a removed one.
  if (options.byNodeId) {
    matchByKey(prev, next, 'nodeId', (a) => a.id, (b) => b.id, pairs, usedPrev);
    return { pairs, usedPrev };
  }

  const threshold = options.threshold ?? DEFAULT_MATCH_THRESHOLD;
  matchByKey(
    prev,
    next,
    'identifier',
    (a) => a.identifier || undefined,
    (b) => b.identifier || undefined,
    pairs,
    usedPrev,
  );
  matchByKey(prev, next, 'signature', specSignatureKey, specSignatureKey, pairs, usedPrev);

  if (usedPrev.size < prev.length && pairs.size < next.length) {
    const remPrev: { p: number; name: string; keys: Set<string> }[] = [];
    for (let p = 0; p < prev.length; p++) {
      if (!usedPrev.has(p)) remPrev.push({ p, name: prev[p].name, keys: facetKeySet(prev[p]) });
    }
    const remNext: { n: number; name: string; keys: Set<string> }[] = [];
    for (let n = 0; n < next.length; n++) {
      if (!pairs.has(n)) remNext.push({ n, name: next[n].name, keys: facetKeySet(next[n]) });
    }
    const candidates: { p: number; n: number; s: number }[] = [];
    for (const b of remNext) {
      for (const a of remPrev) {
        const j = jaccardSets(a.keys, b.keys);
        // Exact upper bound: similarity(a.name, b.name) <= 1.
        if (0.4 + 0.6 * j < threshold) continue;
        const s = 0.4 * similarity(a.name, b.name) + 0.6 * j;
        if (s >= threshold && s > 0) candidates.push({ p: a.p, n: b.n, s });
      }
    }
    assignScored(candidates, 'similarity', pairs, usedPrev);
  }

  return { pairs, usedPrev };
}

/**
 * Pair facets of one section. `seed` carries pairs already decided
 * elsewhere (by node id); the cascade only fills in the rest.
 */
export function matchFacetList(
  prev: readonly IDSFacet[],
  next: readonly IDSFacet[],
  options: { threshold?: number; seed?: Pairing<FacetMatchStep> } = {},
): Pairing<FacetMatchStep> {
  const threshold = options.threshold ?? DEFAULT_MATCH_THRESHOLD;
  const pairs = new Map<number, { prev: number; by: FacetMatchStep }>(options.seed?.pairs);
  const usedPrev = new Set<number>(options.seed?.usedPrev);

  matchByKey(prev, next, 'exact', canonical, canonical, pairs, usedPrev);

  if (usedPrev.size < prev.length && pairs.size < next.length) {
    const prevKeyMap = new Map<number, string>();
    const nextKeyMap = new Map<number, string>();
    matchByKey(
      prev,
      next,
      'key',
      (a, p) => {
        const k = facetKey(a);
        prevKeyMap.set(p, k);
        return `${a.type}\u0000${k}`;
      },
      (b, n) => {
        const k = facetKey(b);
        nextKeyMap.set(n, k);
        return `${b.type}\u0000${k}`;
      },
      pairs,
      usedPrev,
    );

    if (usedPrev.size < prev.length && pairs.size < next.length) {
      const prevByType = new Map<IDSFacet['type'], { p: number; key: string }[]>();
      for (let p = 0; p < prev.length; p++) {
        if (usedPrev.has(p)) continue;
        const type = prev[p].type;
        const key = prevKeyMap.get(p) ?? facetKey(prev[p]);
        const bucket = prevByType.get(type);
        if (bucket) bucket.push({ p, key });
        else prevByType.set(type, [{ p, key }]);
      }
      const candidates: { p: number; n: number; s: number }[] = [];
      for (let n = 0; n < next.length; n++) {
        if (pairs.has(n)) continue;
        const bucket = prevByType.get(next[n].type);
        if (!bucket) continue;
        const bKey = nextKeyMap.get(n) ?? facetKey(next[n]);
        for (const a of bucket) {
          const s = similarity(a.key, bKey);
          if (s >= threshold && s > 0) candidates.push({ p: a.p, n, s });
        }
      }
      assignScored(candidates, 'similar', pairs, usedPrev);
    }
  }

  return { pairs, usedPrev };
}
