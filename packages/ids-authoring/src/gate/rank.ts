/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Did you mean" ranking: Damerau-Levenshtein (optimal string alignment)
 * similarity blended with token overlap, plus an optional caller boost
 * (e.g. property sets applicable to the spec's applicability entities).
 *
 * score = 0.6 · (1 − osa / maxLen) + 0.4 · jaccard(tokens) + boost
 *
 * Comparison is case-insensitive. Tokens split on case changes, digits and
 * separators, so `FireRatng` ↔ `FireRating` and `WallCommon` ↔
 * `Pset_WallCommon` both rank high.
 */

import type { GateCandidate } from './types.js';

const MAX_SCRATCH_LEN = 4096;
let scratchCap = 0;
let scratchA = new Int32Array(0);
let scratchB = new Int32Array(0);
let scratchC = new Int32Array(0);

/** Optimal-string-alignment distance (Damerau-Levenshtein with adjacent transpositions). */
export function osaDistance(a: string, b: string): number {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (!al) return bl;
  if (!bl) return al;
  const needed = bl + 1;
  let prev2: Int32Array;
  let prev: Int32Array;
  let cur: Int32Array;
  if (needed <= MAX_SCRATCH_LEN) {
    if (needed > scratchCap) {
      scratchCap = Math.min(MAX_SCRATCH_LEN, Math.max(needed, scratchCap * 2 || 64));
      scratchA = new Int32Array(scratchCap);
      scratchB = new Int32Array(scratchCap);
      scratchC = new Int32Array(scratchCap);
    }
    prev2 = scratchA;
    prev = scratchB;
    cur = scratchC;
  } else {
    prev2 = new Int32Array(needed);
    prev = new Int32Array(needed);
    cur = new Int32Array(needed);
  }
  for (let j = 0; j <= bl; j++) prev[j] = j;
  let prevAi = 0;
  for (let i = 1; i <= al; i++) {
    const ai = a.charCodeAt(i - 1);
    cur[0] = i;
    let prevBj = 0;
    for (let j = 1; j <= bl; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      let d = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      if (ins < d) d = ins;
      const sub = prev[j - 1] + cost;
      if (sub < d) d = sub;
      if (i > 1 && j > 1 && ai === prevBj && prevAi === bj) {
        const trans = prev2[j - 2] + 1;
        if (trans < d) d = trans;
      }
      cur[j] = d;
      prevBj = bj;
    }
    prevAi = ai;
    const tmp = prev2;
    prev2 = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[bl];
}

/** Lowercase words of a camel-case or separated name, in order. */
export function words(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map((t) => t.toLowerCase())
    .filter(Boolean);
}

interface PreparedName {
  lower: string;
  tokens: Set<string>;
}

const MAX_PREPARED_CACHE = 4096;
const PREPARED_CACHE = new Map<string, PreparedName>();

function prepare(s: string): PreparedName {
  let entry = PREPARED_CACHE.get(s);
  if (!entry) {
    entry = { lower: s.toLowerCase(), tokens: new Set(words(s)) };
    if (PREPARED_CACHE.size >= MAX_PREPARED_CACHE) {
      const oldest = PREPARED_CACHE.keys().next().value;
      if (oldest !== undefined) PREPARED_CACHE.delete(oldest);
    }
    PREPARED_CACHE.set(s, entry);
  }
  return entry;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const t of small) if (large.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

function similarityPrepared(qp: PreparedName, cp: PreparedName): number {
  const q = qp.lower;
  const c = cp.lower;
  const maxLen = Math.max(q.length, c.length) || 1;
  const edit = 1 - osaDistance(q, c) / maxLen;
  return 0.6 * edit + 0.4 * jaccard(qp.tokens, cp.tokens);
}

/** Returns `similarity(query, candidate)` or `undefined` when guaranteed `< minScore`. */
function similarityAbove(qp: PreparedName, cp: PreparedName, minScore: number): number | undefined {
  const q = qp.lower;
  const c = cp.lower;
  const maxLen = Math.max(q.length, c.length) || 1;
  const jac = jaccard(qp.tokens, cp.tokens);
  // Exact IEEE-754 upper bound: osaDistance(q, c) >= |q.length - c.length|.
  const maxEdit = 1 - Math.abs(q.length - c.length) / maxLen;
  if (0.6 * maxEdit + 0.4 * jac < minScore) return undefined;
  const edit = 1 - osaDistance(q, c) / maxLen;
  const base = 0.6 * edit + 0.4 * jac;
  return base < minScore ? undefined : base;
}

export function similarity(query: string, candidate: string): number {
  return similarityPrepared(prepare(query), prepare(candidate));
}

interface PoolMatch {
  readonly value: string;
  readonly base: number;
}

const MAX_POOL_QUERIES = 512;
const STATIC_POOL_CACHE = new WeakMap<readonly string[], Map<string, readonly PoolMatch[]>>();
const ARRAY_ITERATOR = Array.prototype[Symbol.iterator];

/**
 * Internal helper (`gate/context.ts`): freeze an immutable schema name array
 * and enable per-query match memoisation in `rankCandidates`.
 */
export function markStaticPool(pool: readonly string[]): readonly string[] {
  Object.freeze(pool);
  STATIC_POOL_CACHE.set(pool, new Map());
  return pool;
}

function matchesForStaticPool(pool: readonly string[], cache: Map<string, readonly PoolMatch[]>, query: string, minScore: number): readonly PoolMatch[] {
  const key = `${minScore}\0${query}`;
  let matches = cache.get(key);
  if (!matches) {
    const qp = prepare(query);
    const out: PoolMatch[] = [];
    for (let i = 0; i < pool.length; i++) {
      const value = pool[i];
      const base = similarityAbove(qp, prepare(value), minScore);
      if (base !== undefined) out.push({ value, base });
    }
    if (cache.size >= MAX_POOL_QUERIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, out);
    matches = out;
  }
  return matches;
}

export interface RankOptions {
  limit?: number;
  /** Candidates below this blended score (before boost) are dropped. */
  minScore?: number;
  boost?: (candidate: string) => { boost: number; reason?: string } | undefined;
}

/** The best-matching `pool` entries for `query`, best first. */
export function rankCandidates(query: string, pool: Iterable<string>, options: RankOptions = {}): GateCandidate[] {
  const { limit = 5, minScore = 0.3, boost } = options;
  const scored: GateCandidate[] = [];
  const staticCache =
    Array.isArray(pool) && pool[Symbol.iterator] === ARRAY_ITERATOR
      ? STATIC_POOL_CACHE.get(pool)
      : undefined;
  if (staticCache) {
    const matches = matchesForStaticPool(pool as readonly string[], staticCache, query, minScore);
    for (let i = 0; i < matches.length; i++) {
      const { value, base } = matches[i];
      const extra = boost?.(value);
      const score = Math.min(1, base + (extra?.boost ?? 0));
      scored.push(extra?.reason ? { value, score, reason: extra.reason } : { value, score });
    }
  } else {
    let qp: PreparedName | undefined;
    for (const value of pool) {
      qp ??= prepare(query);
      const base = similarityAbove(qp, prepare(value), minScore);
      if (base === undefined) continue;
      const extra = boost?.(value);
      const score = Math.min(1, base + (extra?.boost ?? 0));
      scored.push(extra?.reason ? { value, score, reason: extra.reason } : { value, score });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.value.localeCompare(b.value));
  return scored.slice(0, limit).map((c) => ({ ...c, score: Math.round(c.score * 1000) / 1000 }));
}
