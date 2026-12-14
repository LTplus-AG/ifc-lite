/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Material matching: authored material name (plus the element type as a
 * hint) to ranked dataset entries. {@link Matcher} is the seam; the lexical
 * matcher here needs no network and no model, and an embedding or LLM
 * reranking matcher can replace it behind the same interface.
 */

import { materialKey, type Assignment, type MaterialQuantity } from './calculate.js';
import type { LcaDataset, LcaMaterial } from './dataset.js';
import { cleanMaterialName } from './clean.js';
import { groupHintsFor } from './hints.js';
import { expandSynonyms, lackedTerms, MIN_CONTAINED, nameAffirms, nameImplies, nameNegations, within, type SynonymConcept } from './normalize.js';
import { kindOf, numbers, sameValue, valueGroups, type NameNumber } from './numbers.js';
import { ABBREVIATIONS } from './synonyms.js';
import { tokens } from './words.js';

export interface MatchQuery {
  name: string;
  ifcType?: string;
}

export interface MatchCandidate {
  code: string;
  /** 0..1, comparable within one matcher only. */
  score: number;
}

export interface Matcher {
  /** `signal` aborts when another match in the same batch failed or the caller cancelled. */
  match(query: MatchQuery, dataset: LcaDataset, topK: number, signal?: AbortSignal): Promise<readonly MatchCandidate[]>;
}

/**
 * Lexical scoring weights. They are tuned together with `minScore` in
 * {@link matchMaterials}; change them as a set and re-run the benchmark.
 */
const WEIGHTS = {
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
const edge = (outer: string, inner: string): boolean => outer.startsWith(inner) || outer.endsWith(inner);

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

/** How well candidate tokens cover the query tokens, 0..1. `generic` is the credit for a candidate token inside a query token. */
function coverage(query: readonly string[], candidate: readonly string[], generic: number = WEIGHTS.generic): number {
  if (query.length === 0 || candidate.length === 0) return 0;
  let sum = 0;
  let max = 0;
  for (const q of query) {
    const best = bestSimilarity(q, candidate, generic);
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

/**
 * Mean over concepts of the best-covered alternative: OR within a key, AND
 * across keys. Every key counts the same, so a long key does not carry a
 * short one it misses (`rigid insulation steel`). The mean is scaled by the
 * share of keys covered at all, so one uncovered key of two halves the
 * score twice: `steel insulation` ranks Glaswolle but never assigns it. A
 * candidate in the family every alternative shares covers the key too, less
 * than a term: `Sperrholz` is wood.
 */
function conceptCoverage(concepts: readonly SynonymConcept[], candidate: readonly string[]): number {
  let sum = 0;
  let covered = 0;
  for (const { terms, shared } of concepts) {
    let best = shared !== undefined && candidate.some((t) => within(t, shared)) ? WEIGHTS.generic : 0;
    for (const term of terms) best = Math.max(best, termCoverage(term, candidate));
    sum += best;
    if (best > 0) covered++;
  }
  return concepts.length === 0 ? 0 : (sum / concepts.length) * (covered / concepts.length);
}

interface Indexed {
  material: LcaMaterial;
  nameTokens: string[];
  /** Terms the entry's name negates, as words (`bewehrung` in `Hochbaubeton (ohne Bewehrung)`). */
  lacks: string[][];
  /** The name's tokens and the words it implies outside its negations (armierungsstahl for `Stahlbeton`), which an exclusion also hits. */
  excludable: readonly string[];
  groupTokens: string[];
  /** The lengths in the name, in mm. */
  lengths: ReadonlySet<string>;
  /** {@link valueGroups} keys of the name, lengths included, so `Bohrpfahl 900` finds `900 mm`. */
  groupKeys: ReadonlySet<string>;
  /** {@link valueGroups} keys of the name without lengths: its grades, classes and values. */
  values: ReadonlySet<string>;
  numberCount: number;
}

/**
 * A length in the query matches only the same length (`25cm` and `250 mm`,
 * never the `25` of `C25/30`). Length matches rank first: in `Beton C25/30
 * 20 cm` the 20 cm decides, not the grade's 25.
 */
const lengthsIn = (found: NameNumber[]): string[] => found.flatMap((n) => (n.mm === undefined ? [] : [n.mm]));

/** Excluded terms as their words: an entry is excluded only when it names all of them. */
const termWords = (excluded: readonly string[]): string[][] => excluded.map((x) => x.split(' '));

/** A known abbreviation glued to the start or end of a word (`xps` in `xpsdaemmplatte`, not `eps` in `steps`). */
const glued = (t: string, w: string): boolean => ABBREVIATIONS.has(w) && t.length - w.length >= MIN_CONTAINED && edge(t, w);

/**
 * Whether token `t` names word `w`: alone, in a compound, or as a glued
 * abbreviation. In a multi-word KBOB term a word too short for
 * {@link within} also names a compound it starts or ends (`eps` in
 * `swissporeps`); an authored word does not (`ton` is no part of `beton`).
 */
const names = (t: string, w: string, inTerm: boolean): boolean =>
  t === w || within(t, w) || glued(t, w) || (inTerm && w.length < MIN_CONTAINED && edge(t, w));

/** Whether the tokens name every word of a term, alone or in a compound. */
const namesTerm = (words: readonly string[], tokens: readonly string[]): boolean => words.every((w) => tokens.some((t) => names(t, w, words.length > 1)));

/**
 * Whether an entry names no excluded term, by its name or by what that
 * implies: `Beton ohne Bewehrung` and `Beton ohne Stahl` exclude `Stahlbeton`.
 */
const admitted = (e: Indexed, excluded: readonly string[][]): boolean => !excluded.some((words) => namesTerm(words, e.excludable));

/**
 * Whether the entry's own name lacks a term the authored name affirms, every
 * word of it: `Hochbaubeton (ohne Bewehrung)` for `Beton mit Bewehrung` or
 * `Concrete with rebar`. Still listed, since KBOB books rebar apart, but
 * never assigned. Every `:` part counts: `Wall:Beton:mit Bewehrung` too.
 */
const lacksAffirmed = (e: Indexed, affirmed: readonly string[]): boolean => e.lacks.some((words) => namesTerm(words, affirmed));

/**
 * A kind of number (grade, percentage, bare value) in which both the name and
 * the entry state a value the other does not: `EPS 100` for `EPS 200`,
 * `C30/37` for `C25 XC4`, `EPS 100 30 kg/m3` for `EPS 200 30 kg/m3`. A side
 * whose values all agree never conflicts (`EPS 200` for `EPS 200 30 kg/m3`),
 * kinds apart never do (`RC 25` or `C25/30` for `25 %`), nor do lengths,
 * since an authored length is the modelled thickness rather than a product
 * variant (`Beton 20 cm` for `Beton 30 cm`).
 */
function conflicts(e: Indexed, groups: readonly string[]): boolean {
  const unmatched = (from: readonly string[], to: readonly string[]) => from.some((k) => !holdsSame(to, k));
  const values = [...e.values];
  return (['grade', 'percent', 'bare'] as const).some((kind) => {
    const asked = groups.filter((k) => kindOf(k) === kind);
    const stated = values.filter((v) => kindOf(v) === kind);
    return unmatched(asked, stated) && unmatched(stated, asked);
  });
}

/** Whether some of `keys` names the same value as `key`. */
function holdsSame(keys: Iterable<string>, key: string): boolean {
  for (const k of keys) if (sameValue(key, k)) return true;
  return false;
}

const index = new WeakMap<LcaDataset, Indexed[]>();

function indexed(dataset: LcaDataset): Indexed[] {
  let entries = index.get(dataset);
  if (!entries) {
    entries = dataset.materials.map((material) => {
      const nameTokens = [...tokens(material.name.de), ...tokens(material.name.fr)];
      const nameNumbers = [...numbers(material.name.de), ...numbers(material.name.fr)];
      return {
        material,
        nameTokens,
        lacks: termWords([...lackedTerms(material.name.de), ...lackedTerms(material.name.fr)]),
        excludable: [...new Set([...nameTokens, ...nameImplies(material.name.de), ...nameImplies(material.name.fr)])],
        groupTokens: tokens(material.group.de),
        lengths: new Set(lengthsIn(nameNumbers)),
        groupKeys: new Set([...valueGroups(material.name.de, true), ...valueGroups(material.name.fr, true)]),
        values: new Set([...valueGroups(material.name.de), ...valueGroups(material.name.fr)]),
        numberCount: new Set(nameNumbers.map((n) => n.value)).size,
      };
    });
    index.set(dataset, entries);
  }
  return entries;
}

/** Rank dataset entries for one authored name. Synchronous; {@link lexicalMatcher} wraps it. */
export function lexicalMatch(query: MatchQuery, dataset: LcaDataset, topK = 5): MatchCandidate[] {
  const cleaned = cleanMaterialName(query.name);
  const { excluded, swallowed } = nameNegations(query.name);
  const direct = [...tokens(cleaned), ...swallowed];
  const synonyms = expandSynonyms(cleaned);
  if (direct.length === 0 && synonyms.concepts.length === 0) return [];

  const prefixes = groupHintsFor(query.ifcType).map((h) => `${h}.`);
  const queryLengths = [...new Set(lengthsIn(numbers(cleaned)))];
  const queryGroups = valueGroups(cleaned);
  // Shared groups break ties. An exact key counts double, so `C30/37` ranks
  // `C30/37` over `C30`; a grade triple, so `C30 XC4` ranks `C30/37` over `C25/30 XC4`.
  const groupWeights = queryGroups.map((k) => [k, kindOf(k) === 'grade' ? 3 : 1] as const);

  const excludedWords = termWords(excluded);
  const scored = indexed(dataset).filter((e) => admitted(e, excludedWords)).map((e) => {
    const viaSynonyms = conceptCoverage(synonyms.concepts, e.nameTokens);
    // A fully explained generic name ("Stahl", "Glas") ranks what it implies
    // first, so a niche entry that merely repeats the word does not win; the
    // word itself still counts, as a fallback below them.
    const directScore = coverage(direct, e.nameTokens);
    const name = synonyms.complete
      ? Math.max(viaSynonyms, WEIGHTS.explained * directScore)
      : Math.max(directScore, WEIGHTS.synonym * viaSynonyms);
    const hinted = prefixes.length === 0 || prefixes.some((p) => e.material.code.startsWith(p));
    const sharedLengths = queryLengths.filter((mm) => e.lengths.has(mm)).length;
    const sharedGroups = groupWeights.reduce((n, [k, weight]) => n + (e.groupKeys.has(k) ? 2 * weight : holdsSame(e.groupKeys, k) ? weight : 0), 0);
    const score = Math.min(1, name + WEIGHTS.group * coverage(direct, e.groupTokens)) * (hinted ? 1 : WEIGHTS.offHint);
    return { e, directScore, viaSynonyms, sharedLengths, sharedGroups, score };
  });
  return scored
    .filter((s) => s.score > 0)
    // Ties: shared lengths, then the authored words (`Wärmedämmung, EPS`:
    // EPS over Glaswolle), then the synonym keys (`prefabbeton gevel`:
    // Betonfertigteil over Magerbeton), then shared number groups (EPS 200
    // over a shorter EPS 100), then the shorter name, then fewer numbers
    // (plain "Hochbaubeton" over "Hochbaubeton C25/30").
    .sort((a, b) =>
      b.score - a.score ||
      b.sharedLengths - a.sharedLengths ||
      b.directScore - a.directScore ||
      b.viaSynonyms - a.viaSynonyms ||
      b.sharedGroups - a.sharedGroups ||
      a.e.nameTokens.length - b.e.nameTokens.length ||
      a.e.numberCount - b.e.numberCount ||
      (a.e.material.code < b.e.material.code ? -1 : 1))
    .slice(0, topK)
    .map((s) => ({ code: s.e.material.code, score: s.score }));
}

export const lexicalMatcher: Matcher = {
  match: (query, dataset, topK) => Promise.resolve(lexicalMatch(query, dataset, topK)),
};

export interface MaterialMatch {
  /** The trimmed material key (see `materialKey`), not the authored spelling. Join rows on `materialKey(row.materialName)`. */
  materialName: string;
  /**
   * Best candidate first. Empty when nothing scored. Candidates the name
   * excludes, and codes the loaded edition does not have, are dropped.
   */
  candidates: readonly MatchCandidate[];
}

export interface MatchOptions {
  /** Must return codes of the loaded edition; any other code is dropped. */
  matcher?: Matcher;
  topK?: number;
  /** Candidates below this score are not auto-assigned (still listed). Default 0.5. */
  minScore?: number;
  /** Names matched at once. Keep low for rate-limited model matchers. Default 4. */
  concurrency?: number;
  signal?: AbortSignal;
}

function mostFrequent(counts: ReadonlyMap<string, number>): string | undefined {
  let best: string | undefined;
  let bestCount = 0;
  for (const [type, n] of counts) {
    if (n > bestCount) {
      best = type;
      bestCount = n;
    }
  }
  return best;
}

/** `work`, rejected as soon as `signal` aborts: a matcher that ignores the signal cannot hold a cancelled batch. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // The pool may never settle; a later rejection repeats the one reported here.
    work.catch(() => {
      // swallow-ok: the batch already rejects with the abort reason.
    });
    return Promise.reject(signal.reason);
  }
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener('abort', stop));
}

/**
 * Match each distinct material name once, using the most frequent element
 * type among its shares as the hint, and auto-assign the best candidate when
 * it clears `minScore`. A name whose negation may have swallowed an affirmed
 * word (`ohne Putz: Kalksandstein`) is listed but never assigned, whatever
 * the matcher, and so is one whose best candidate conflicts with its numbers
 * (`EPS 100` for `EPS 200`) or lacks a word the name affirms: unresolved beats
 * a wrong factor. Results keep first-seen name order.
 */
export async function matchMaterials(
  shares: readonly MaterialQuantity[],
  dataset: LcaDataset,
  options: MatchOptions = {},
): Promise<{ matches: MaterialMatch[]; assignments: Map<string, Assignment> }> {
  const { matcher = lexicalMatcher, topK = 5, minScore = 0.5, concurrency = 4 } = options;
  if (!Number.isInteger(topK) || topK < 0) throw new RangeError(`topK must be an integer >= 0, got ${topK}`);
  // Aborted on the first failure so in-flight model calls stop too.
  const batch = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, batch.signal]) : batch.signal;
  const typeCounts = new Map<string, Map<string, number>>();
  for (const s of shares) {
    const key = materialKey(s.materialName);
    if (!key) continue;
    let counts = typeCounts.get(key);
    if (!counts) typeCounts.set(key, (counts = new Map()));
    if (s.ifcType) counts.set(s.ifcType, (counts.get(s.ifcType) ?? 0) + 1);
  }
  const queries = [...typeCounts].map(([name, counts]) => ({ name, ifcType: mostFrequent(counts) }));
  const matches: MaterialMatch[] = new Array(queries.length);
  let next = 0;
  const worker = async () => {
    while (next < queries.length) {
      signal.throwIfAborted();
      const i = next++;
      try {
        matches[i] = { materialName: queries[i].name, candidates: await matcher.match(queries[i], dataset, topK, signal) };
      } catch (err) {
        // Stop the other workers: the caller already has the rejection.
        next = queries.length;
        batch.abort(err);
        throw err;
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(concurrency) || 1, queries.length));
  await untilAborted(Promise.all(Array.from({ length: workers }, worker)), signal);
  // A cancelled batch never returns assignments, also when a matcher ignored
  // the signal or the abort landed after the last match resolved.
  signal.throwIfAborted();
  // Exclusions and unclear negations hold for every matcher, not only the lexical one.
  const byCode = new Map(indexed(dataset).map((e) => [e.material.code, e]));
  const assignments = new Map<string, Assignment>();
  for (const m of matches) {
    const { excluded, unclear } = nameNegations(m.materialName);
    const excludedWords = termWords(excluded);
    m.candidates = m.candidates.filter((c) => {
      const e = byCode.get(c.code);
      return e !== undefined && admitted(e, excludedWords);
    });
    const best = m.candidates[0];
    const top = best && byCode.get(best.code);
    if (
      top && !unclear && best.score >= minScore &&
      !conflicts(top, valueGroups(cleanMaterialName(m.materialName))) &&
      !lacksAffirmed(top, nameAffirms(m.materialName))
    ) {
      assignments.set(m.materialName, { code: best.code });
    }
  }
  return { matches, assignments };
}
