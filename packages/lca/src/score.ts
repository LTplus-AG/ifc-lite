/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How well a dataset entry's tokens cover an authored name, directly and through its synonyms. */

import { MIN_CONTAINED, within, type SynonymConcept } from './normalize.js';

/**
 * Lexical scoring weights. They are tuned together with `minScore` in
 * `matchMaterials` (match.ts); change them as a set and re-run the benchmark.
 */
export const WEIGHTS = {
  /** The candidate token is a compound of the query token (`beton` in `hochbaubeton`). */
  compound: 0.85,
  /** The query token is a compound of the candidate token: the candidate is more generic. */
  generic: 0.7,
  /** Coverage blend: mean best match per query token vs the single best. */
  mean: 0.6,
  best: 0.4,
  /** Coverage through synonym concepts counts slightly less than the authored words. */
  synonym: 0.9,
  /** The authored word itself, when synonyms explain the whole name: a fallback below them. */
  explained: 0.7,
  /** Bonus for matching the material group heading. */
  group: 0.1,
  /**
   * Factor for entries outside the element type's plausible groups: a hint,
   * not a filter. Mild enough that an exact off-hint name (0.9) still beats
   * a half-matching hinted one (0.8 with the group bonus).
   */
  offHint: 0.9,
} as const;

/** `inner` starts or ends `outer`. */
export const edge = (outer: string, inner: string): boolean => outer.startsWith(inner) || outer.endsWith(inner);

/** `inner` starts or ends the compound `outer`: `stahl` in `Stahlbeton`, not `roof` in `Fireproofing`. */
const affix = (outer: string, inner: string): boolean => inner.length >= MIN_CONTAINED && edge(outer, inner);

function tokenSimilarity(q: string, c: string, generic: number): number {
  if (q === c) return 1;
  if (within(c, q)) return WEIGHTS.compound;
  return affix(q, c) ? generic : 0;
}

/** The best similarity of query token `q` to any candidate token. */
function bestSimilarity(q: string, candidate: readonly string[], generic: number): number {
  let best = 0;
  for (const c of candidate) {
    best = Math.max(best, tokenSimilarity(q, c, generic));
    if (best === 1) break;
  }
  return best;
}

/** How well candidate tokens cover the query tokens, 0..1. */
export function coverage(query: readonly string[], candidate: readonly string[]): number {
  if (query.length === 0 || candidate.length === 0) return 0;
  let sum = 0;
  let max = 0;
  for (const q of query) {
    const best = bestSimilarity(q, candidate, WEIGHTS.generic);
    sum += best;
    max = Math.max(max, best);
  }
  return WEIGHTS.mean * (sum / query.length) + WEIGHTS.best * max;
}

/** The share of a KBOB term's words the candidate names: half of `Dichtungsbahn Gummi EPDM` is no EPDM membrane. */
function termCoverage(term: readonly string[], candidate: readonly string[]): number {
  let sum = 0;
  for (const q of term) sum += bestSimilarity(q, candidate, 0);
  return term.length === 0 ? 0 : sum / term.length;
}

/** A candidate word holds the family every alternative shares: `Sperrholz` is wood. */
const inFamily = (shared: string | undefined, candidate: readonly string[]): boolean => shared !== undefined && candidate.some((t) => within(t, shared));

/**
 * Whether the candidate names a key, by every word of the key itself or of
 * one term, or by the family: `Massivholzplatte` names `holz`,
 * `Betonfertigteil` names `vorfabriziert`, and `Dichtungsbahn` alone names
 * neither key of `Bitumen EPDM`.
 */
function names({ words, terms, shared }: SynonymConcept, candidate: readonly string[]): boolean {
  const all = (w: readonly string[], generic: number) => w.length > 0 && w.every((q) => bestSimilarity(q, candidate, generic) > 0);
  return all(words, WEIGHTS.generic) || terms.some((t) => all(t, 0)) || inFamily(shared, candidate);
}

/**
 * Mean over concepts of the best-covered alternative: OR within a key, AND
 * across keys. Every key counts the same, so a long key does not carry a
 * short one it misses (`rigid insulation steel`). The mean is scaled by the
 * share of keys the candidate {@link names}, so one unnamed key of two halves
 * the score twice: `steel insulation` ranks Glaswolle but never assigns it,
 * nor does `Bitumen EPDM` assign the EPDM membrane. The family covers a key
 * less than a term. `named` is {@link keysNamed}, when the caller has it.
 */
export function conceptCoverage(concepts: readonly SynonymConcept[], candidate: readonly string[], named = keysNamed(concepts, candidate)): number {
  let sum = 0;
  for (const { terms, shared } of concepts) {
    let best = inFamily(shared, candidate) ? WEIGHTS.generic : 0;
    for (const term of terms) best = Math.max(best, termCoverage(term, candidate));
    sum += best;
  }
  return concepts.length === 0 ? 0 : (sum / concepts.length) * named;
}

/** The share of keys the candidate {@link names}: `Massivholzplatte` names one of `Beton Holz`. */
export function keysNamed(concepts: readonly SynonymConcept[], candidate: readonly string[]): number {
  return concepts.length === 0 ? 0 : concepts.filter((c) => names(c, candidate)).length / concepts.length;
}
