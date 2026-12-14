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
import { cleanMaterialName, lexicalName, qualifiedAlike } from './clean.js';
import { hintedGroups } from './hints.js';
import { expandSynonyms, headedBy, lackedTerms, MIN_CONTAINED, type SynonymConcept, nameAffirms, nameImplies, nameNegations, within } from './normalize.js';
import { kindOf, numbers, sameValue, valueGroups, type NameNumber } from './numbers.js';
import { ABBREVIATIONS, BINDER_STEMS, BINDERS, DECISIVE_KEYS, FAMILY, MASONRY_GROUP, NO_ENTRY_FAMILY, PHRASE_FAMILY } from './synonyms.js';
import { conceptCoverage, coverage, edge, inFamily, keysNamed, WEIGHTS } from './score.js';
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

/** A binder word or a compound it heads (`klebemoertel`, `moertelbett`), not `mortarboard` or `rendering`. */
const isBinder = (t: string) => BINDERS.some((b) => headedBy(t, b)) || BINDER_STEMS.some((b) => within(t, b) && !/(?:frei|los)(?:e|en|er|es|em)?$/.test(t));

const outrightByWord = new WeakMap<LcaDataset, Map<string, MatchCandidate | undefined>>();

/** Whether a key is a family's generic word (`wood`, `holz`), not a product that shares it (`plywood`). */
const isFamilyKey = (key: string, families: readonly string[]) => families.some((f) => key === f || FAMILY[key] === f);

/** The entry one word names with a synonym's confidence or better; memoised, since the same qualifiers recur. */
function outright(word: string, dataset: LcaDataset): MatchCandidate | undefined {
  let byWord = outrightByWord.get(dataset);
  if (!byWord) outrightByWord.set(dataset, (byWord = new Map()));
  if (!byWord.has(word)) {
    const [best] = lexicalMatch({ name: word }, dataset, 1);
    byWord.set(word, best && best.score >= WEIGHTS.synonym ? best : undefined);
  }
  return byWord.get(word);
}

/**
 * Whether the name leaves its best entry undecided. A unit entry (KBOB's
 * masonry, or what a unit or stone key names) beside a binder may mean the
 * mortar (`Kalksandstein Klebemörtel`, `Granite tiles adhesive`). A decisive key
 * decides only when the rest of the name names no other material outright
 * (not `Sand lime brick Steinwolle`, `MDF Sand` or `Sandlime blocks Platte`).
 */
function undecided(name: string, e: Indexed, dataset: LcaDataset, minScore: number): boolean {
  const words = tokens(name);
  const units = expandSynonyms(name).concepts.filter((c) => DECISIVE_KEYS.has(c.key));
  // A binder the entry's own name does not qualify alike (`Panneau de fibres … colle UF`) beside a unit the keys or KBOB's masonry name.
  const unit = e.material.code.startsWith(MASONRY_GROUP) || units.some((c) => keysNamed([c], e.nameTokens) > 0);
  if (unit && words.some((w) => isBinder(w) && !qualifiedAlike(name, w, [e.material.name.de, e.material.name.fr]))) return true;
  if (units.length === 0) return false;
  // The words the unit keys do not name, each key word once (`Sand lime brick jointing sand` keeps a `sand`).
  const unitWords = units.flatMap((c) => c.words);
  const rest = words.filter((w) => {
    const at = unitWords.indexOf(w);
    if (at >= 0) unitWords.splice(at, 1);
    return at < 0;
  });
  const families = units.map((c) => PHRASE_FAMILY[c.key]).filter((f) => f !== undefined);
  // A word of the key's family is no other material either (`holz` beside MDF).
  const ofFamily = (w: string) => families.length > 0 && expandSynonyms(w).concepts.some((c) => isFamilyKey(c.key, families));
  // Nor is the head of the entry's own compound (`Platte` of Faserplatte, `Stein` of Kalksandstein), but `sand` there is.
  const other = rest.filter((w) => !ofFamily(w) && !e.nameTokens.some((t) => headedBy(t, w)));
  // Each word on its own, scoring as a synonym would or better: `plate` only resembles `plat` (Flachglas, verre plat).
  return other.some((w) => { const n = outright(w, dataset); return n !== undefined && n.score >= minScore && n.code !== e.material.code; });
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

/** Dataset entries a name's negations leave: `Beton ohne Bewehrung` drops Stahlbeton. */
export function admissible(name: string, dataset: LcaDataset): LcaMaterial[] {
  const excludedWords = termWords(nameNegations(name).excluded);
  return indexed(dataset).filter((e) => admitted(e, excludedWords)).map((e) => e.material);
}

/** Rank dataset entries for one authored name. Synchronous; {@link lexicalMatcher} wraps it. */
export function lexicalMatch(query: MatchQuery, dataset: LcaDataset, topK = 5): MatchCandidate[] {
  const cleaned = lexicalName(query.name);
  const { excluded, swallowed } = nameNegations(query.name);
  const expanded = expandSynonyms(cleaned);
  // A key with no entry (`granite`) admits only entries of its material's family (Natursteinplatte),
  // and its own words name none, so the other words cannot pick a product (`Granite façade`, `Pierre naturelle steel`).
  // A word that names another entry outright must be in the entry's name whole: `sand` in Kalksandstein
  // is no `Sandlime sand steel`, while `grey` or `115` in `Sand lime grey masonry` names nothing.
  const noEntry = expanded.concepts.filter((c) => c.terms.length === 0);
  const families = noEntry.map((c) => NO_ENTRY_FAMILY[c.key]);
  const stemWords = new Set(noEntry.flatMap((c) => c.words));
  // Beside a stem, only words that name an entry count (`plancher` may not pick a worktop by resembling `plan`),
  // unless the name names the family itself and ranks as main does (`Naturstein - Granit grau`).
  const words = tokens(cleaned);
  const glossed = families.every((f) => words.some((w) => w.includes(f)));
  const authored = words.filter((w) => !stemWords.has(w) && (glossed || outright(w, dataset) !== undefined));
  const ofFamilies = (e: Indexed) => families.every((f) => inFamily(f, e.nameTokens)) &&
    (glossed || authored.every((w) => e.nameTokens.includes(w) || outright(w, dataset)?.code === e.material.code));
  const direct = [...authored, ...swallowed];
  // A key's family adds nothing beside it: MDF is wood, so `MDF Platte Holz` is MDF (but `MDF plywood` names two boards).
  const subsumed = expanded.concepts.map((c) => PHRASE_FAMILY[c.key]).filter((f) => f !== undefined);
  const kept = (c: SynonymConcept) => c.terms.length > 0 && !isFamilyKey(c.key, subsumed);
  const synonyms = { ...expanded, concepts: expanded.concepts.filter(kept) };
  if (direct.length === 0 && synonyms.concepts.length === 0) return [];

  const inHinted = hintedGroups(query.ifcType);
  const queryLengths = [...new Set(lengthsIn(numbers(cleaned)))];
  const queryGroups = valueGroups(cleaned);
  // Shared groups break ties. An exact key counts double, so `C30/37` ranks
  // `C30/37` over `C30`; a grade triple, so `C30 XC4` ranks `C30/37` over `C25/30 XC4`.
  const groupWeights = queryGroups.map((k) => [k, kindOf(k) === 'grade' ? 3 : 1] as const);

  const excludedWords = termWords(excluded);
  const scored = indexed(dataset).filter((e) => admitted(e, excludedWords) && ofFamilies(e)).map((e) => {
    const viaSynonyms = conceptCoverage(synonyms.concepts, e.nameTokens);
    // A fully explained generic name ("Stahl", "Glas") ranks what it implies
    // first, so a niche entry that merely repeats the word does not win; the
    // word itself still counts, as a fallback below them. With several keys,
    // the words count only as far as the candidate names the keys: `Beton
    // Stahl` and `Beton Stahl Sichtqualität` are no Hochbaubeton.
    // keysNamed counts a key named only by its own words, which conceptCoverage
    // counts only when a term covers it too: `Betonfertigteil` names `beton`.
    const share = synonyms.concepts.length > 1 ? keysNamed(synonyms.concepts, e.nameTokens) : 1;
    // Guarded for ties too: the words of keys a candidate does not name rank nothing.
    const directScore = coverage(direct, e.nameTokens) * share;
    const name = synonyms.complete
      ? Math.max(viaSynonyms, WEIGHTS.explained * directScore)
      : Math.max(directScore, WEIGHTS.synonym * viaSynonyms);
    const hinted = inHinted?.(e.material.code) ?? true;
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
 * (`EPS 100` for `EPS 200`), lacks a word the name affirms, or is the lexical matcher's
 * pick left {@link undecided} (a unit beside a binder or another material): unresolved beats a
 * wrong factor. Results keep first-seen name order.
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
      !lacksAffirmed(top, nameAffirms(m.materialName)) &&
      (matcher !== lexicalMatcher || !undecided(lexicalName(m.materialName), top, dataset, minScore))
    ) {
      assignments.set(m.materialName, { code: best.code });
    }
  }
  return { matches, assignments };
}
