/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Domain knowledge for matching authored material names to KBOB entries:
 * negation reading, numbers and cross-lingual synonyms (element-type hints
 * are in hints.ts). Ported from the llm-lca-material-match preprocessing.
 */

import { cleaning, COUNTS, folded, ITEM_WORDS, KEYWORDS, trimEndWhile } from './clean.js';
import { affirmed, GENERIC, NEGATION, spaced, tokens } from './words.js';
import { ALSO_EXCLUDES, cancelsImplied, FAMILY, IMPLIED_BY_WORD, IMPLIES, IN_COMPOUND, PHRASE_FAMILY, SPELLED_OUT, SYNONYMS, WHOLE_WORD } from './synonyms.js';

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Length units, read as numbers in numbers.ts. */
export const UNITS = 'mm|cm|dm|m';
const UNIT_SUFFIX = new RegExp(`(?:${UNITS})$`);
const nonWord = (ch: string) => !WORD_CHAR.test(ch);
/** `text` without trailing marks and a length unit after a number: `10 mm.` gives `10`. */
function unitless(text: string): string {
  const t = trimEndWhile(text, nonWord);
  const unit = UNIT_SUFFIX.exec(t);
  const rest = unit ? t.slice(0, unit.index).trimEnd() : t;
  return (/\d$/.test(rest) ? rest : t).trim();
}

/**
 * Splits a negation into items, keeping the separator: a repeated negation
 * (`und ohne`, French `ni`) starts a sure item, a plain conjunction an
 * unclear one.
 */
const ITEM_BREAK = new RegExp(String.raw`(?<![a-z])(${ITEM_WORDS})(?![a-z])`);
const SURE_BREAK = new RegExp(String.raw`^(?:${KEYWORDS}|sans|nor|noch)$`);
const sureBreak = (sep: string, opener: string) => (sep === 'ni' ? opener === 'sans' : SURE_BREAK.test(sep));

export interface Negated {
  /**
   * Terms the name says it lacks, and the KBOB terms their synonyms imply;
   * a multi-word term (`osb platte`) excludes only entries with all its words.
   */
  excluded: string[];
  /**
   * Words after the head of a negated item, which the negation may have
   * swallowed: `Kalksandstein` in `ohne Putz: Kalksandstein`. They still
   * count as candidates.
   */
  swallowed: string[];
  /** The scope is not certain (swallowed words, or a list joined by a plain `und`): never auto-assign. */
  unclear: boolean;
}

interface Reading extends Negated {
  /** The last negation runs to the end of the text, so in a `:` part it may continue into the next. */
  open: boolean;
  /** That negation ends on its keyword (`Beton ohne`), so its object is in the next part. */
  dangling: boolean;
  /** When dangling, the folded text from that negation's keyword on, trailing marks trimmed (`ohne` of `Putz ohne,`, `ohne Farbe noch`). */
  tail: string;
  /** Synonym terms of the negated words, excluded only where the name does not affirm them (see {@link withSynonyms}). */
  synonyms: string[];
}

/**
 * Words a text implies (`Stahlbeton`, `bewehrt`: rebar). A denial or a fibre
 * right before an implying word cancels it across whitespace or one unspaced hyphen or dash only:
 * `nicht bewehrt` and `GFK-bewehrt`, never `nicht, bewehrt` or `nicht 200 bewehrt`.
 */
function impliedIn(t: string, keys: readonly (typeof SYNONYM_KEYS)[number][]): string[] {
  // Words at even indices, separators between them; a negation becomes a boundary.
  const pieces = folded(t).replace(NEGATION, ',').split(/([^a-z]+)/);
  const cancelled = (i: number) => i >= 2 && /^(?:\s+|[-\u00ad\u2010-\u2015\u2212])$/u.test(pieces[i - 1]) && cancelsImplied(pieces[i - 2]);
  return [...pieces.flatMap((w, i) => (i % 2 === 0 && !cancelled(i) ? IMPLIED_BY_WORD.get(w) ?? [] : [])), ...keys.flatMap((k) => k.implies)];
}

/**
 * Words the texts affirm, with what their synonym keys affirm: the words of
 * a lone term, the family word all alternatives share, and the implied words
 * `implied` admits. A key with alternatives affirms none of them: `Masonry`
 * does not say which of Backstein, Kalksandstein or Zementstein; `Timber`
 * does say holz.
 */
const affirmedBy = (texts: readonly string[], implied: (w: string) => boolean) =>
  new Set(texts.flatMap((t) => {
    const { keys } = matchConcepts(t);
    return [...tokens(t), ...keys.flatMap((k) => k.affirms), ...impliedIn(t, keys).filter(implied)];
  }));

/** Containment needs at least this many characters on the shorter side. */
export const MIN_CONTAINED = 4;

/** `inner` is part of the compound `outer` (`beton` in `hochbaubeton`). */
export const within = (outer: string, inner: string): boolean => inner.length >= MIN_CONTAINED && outer.includes(inner);

/**
 * The excluded words plus the negated synonym terms the name does not affirm
 * in full, each word alone or as the head of a compound: `Dichtungsbahn ohne
 * EPDM` and `Kunststoffdichtungsbahnen ohne EPDM` keep Dichtungsbahn;
 * `Stahlbeton without steel` keeps `stahl` excluded. `spared`: the name
 * affirms a negated term in full, which {@link toNegated} reads as unclear.
 */
function withSynonyms(excluded: Iterable<string>, synonyms: readonly string[], affirmed: () => Set<string>): { terms: string[]; spared: boolean } {
  const spared = synonyms.length > 0 ? [...affirmed()] : [];
  const kept = synonyms.filter((term) => !term.split(' ').every((w) => spared.some((t) => headedBy(t, w))));
  return { terms: [...new Set([...excluded, ...kept])], spared: kept.length < synonyms.length };
}

/** Whether `t` is `w` or a compound headed by it, inflected too (`Kunststoffdichtungsbahnen`), not one it starts (`Stahlbeton`). */
function headedBy(t: string, w: string): boolean {
  if (t === w) return true;
  const at = t.lastIndexOf(w);
  return w.length >= MIN_CONTAINED && at >= 0 && INFLECTIONS.has(t.slice(at + w.length));
}
const INFLECTIONS = new Set(['', 'e', 'en', 'n', 's', 'es', 'er', 'ern']);

function read(text: string): Reading {
  const flat = folded(text);
  const excluded = new Set<string>();
  const synonyms: string[] = [];
  const swallowed: string[] = [];
  let unclear = false;
  let open = false;
  let dangling = false;
  let tail = '';
  for (const match of flat.matchAll(NEGATION)) {
    // ['', keyword, text, separator, text, ...]: each text follows its separator.
    const parts = match[0].split(ITEM_BREAK);
    open = match.index + match[0].length === flat.length;
    // The last keyword or conjunction has no object: carried from the next `:`
    // part when open (`dangling`), lost when a mark closed it (`ohne; Putz`).
    const objectless = !WORD_CHAR.test(parts[parts.length - 1]);
    dangling = open && objectless;
    // From the negation's keyword, so a carried `ohne Farbe noch` keeps its next part negated.
    if (dangling) tail = trimEndWhile(flat.slice(match.index), nonWord);
    if (objectless && !open) unclear = true;
    // `Isolation ni EPS ni XPS`, or nickel in `Stahlblech Ni verzinkt Ni-beschichtet`: never assign, exclude nothing.
    const opener = parts[1];
    const sansless = opener === 'ni';
    if (sansless) unclear = true;
    for (let i = 1; i < parts.length; i += 2) {
      const [head, ...rest] = tokens(parts[i + 1]);
      if (head === undefined) {
        // `ohne PU`, `ohne 2 cm`: negated text with no token to exclude still says the name
        // lacks something, except the end of a range (`ohne Bewehrung 10 und 20`).
        const item = parts[i + 1];
        const rangeEnd = i > 1 && !sureBreak(parts[i], opener) && /^\d+(?:[.,]\d+)?$/.test(unitless(item)) && /\d$/.test(unitless(parts[i - 1]));
        if (WORD_CHAR.test(item) && !rangeEnd) unclear = true;
        continue;
      }
      swallowed.push(...rest);
      // `ohne PU Schaum`: the negated word is too short to be the head.
      const first = /[a-z]+/.exec(parts[i + 1])?.[0];
      const shortFirst = first !== head && first?.length === 2 && !GENERIC.has(first);
      if (rest.length > 0 || shortFirst || !sureBreak(parts[i], opener)) unclear = true;
      if (sansless) continue;
      for (const t of [head, ...(Object.hasOwn(SPELLED_OUT, head) ? SPELLED_OUT[head] : [])]) excluded.add(t);
      synonyms.push(...headSynonyms(parts[i + 1], head));
    }
  }
  return { excluded: [...excluded], swallowed, unclear, open, dangling, tail, synonyms };
}

/**
 * What a dataset entry's name says it lacks: its negated words, spelled out,
 * plus the one term a synonym key implies (`ohne Bewehrung` lacks
 * `armierungsstahl`). A key with alternatives adds none: lacking
 * `Waermedaemmung` does not say which insulation.
 */
export function lackedTerms(name: string): string[] {
  const { excluded } = read(name);
  return [...excluded, ...excluded.flatMap((w) => (Object.hasOwn(SYNONYMS, w) && SYNONYMS[w].length === 1 ? [tokens(SYNONYMS[w][0]).join(' ')] : []))];
}

interface PartsReading extends Negated {
  synonyms: string[];
  /** The texts that affirm: parts no dangling keyword carries into, a dangling part read as one with its object. */
  texts: string[];
}

/** One text read alone. */
function readAlone(text: string): PartsReading {
  const r = read(text);
  // `Beton ohne`: nothing follows to carry the object from.
  return { ...r, unclear: r.unclear || r.dangling, texts: [text] };
}

/**
 * What any text affirms spares a negated synonym in every part
 * (`Wall:Dichtungsbahn:ohne EPDM`). A name that negates what it affirms,
 * itself, a synonym or its family, is unclear: which part wins is a guess. Negating the
 * word itself (`Steel without steel`) spares nothing; a negated compound head
 * excludes nothing, as a negated synonym would not (`Sperrholz ohne Holz`
 * reads like `Sperrholz ohne wood`).
 */
function toNegated({ excluded, synonyms, swallowed, unclear, texts }: PartsReading): Negated {
  const words = texts.flatMap(tokens);
  const self = excluded.some((w) => words.includes(w));
  const inside = (w: string | undefined) => w !== undefined && words.some((t) => within(t, w));
  const contradicts = self || excluded.some((w) => inside(w) || inside(Object.hasOwn(FAMILY, w) ? FAMILY[w] : undefined));
  const headed = (w: string) => words.some((t) => t !== w && headedBy(t, w));
  // Implied words only say what the name has, so they spare nothing.
  const spare = self ? () => new Set<string>() : () => affirmedBy(texts, () => false);
  const { terms, spared } = withSynonyms(excluded.filter((w) => !headed(w)), synonyms, spare);
  // A spared term or family is affirmed and negated at once: `Timber without wood`, `Rigips ohne Gipsplatte`.
  // So is a key whose every term, or whose family, the negation rules out: `Edelstahl ohne Blech`, `Wood MDF ohne Holz`.
  const excludedWords = terms.map((x) => x.split(' '));
  const ruledOut = (term: readonly string[]) => excludedWords.some((x) => x.every((w) => term.some((t) => t === w || within(t, w))));
  const empties = (k: (typeof SYNONYM_KEYS)[number]) => (k.concept.terms.length > 0 && k.concept.terms.every(ruledOut)) || (k.phraseFamily !== undefined && terms.includes(k.phraseFamily));
  const emptied = terms.length > 0 && texts.some((t) => matchConcepts(t).keys.some(empties));
  return { excluded: terms, swallowed, unclear: unclear || contradicts || spared || emptied };
}

/** What a name excludes: `Polystyrol (ohne XPS)` rules out every XPS entry. */
export const negated = (name: string): Negated => toNegated(readAlone(name));

/**
 * Negations of an authored name, read per `:` part, since cleaning may drop
 * a wrapper part (`Floor:Beton:ohne EPS`). A negation still open at the end
 * of a part may continue into the next part that counts (see `COUNTS`):
 * - with its object already in the part, it is unclear when it runs into the
 *   matched text (`Kalksandstein ohne Putz: Beton`, or any part when cleaning
 *   kept the whole name), and ignored before a dropped wrapper
 *   (`Wall:Beton ohne Bewehrung:Exterior`);
 * - ending on its keyword, the next part is its object (`Beton ohne:
 *   Bewehrung`, also when no part was kept); unclear when that is the part
 *   cleaning kept, when it excludes nothing (`ohne:200`, `ohne:;Putz`), or
 *   when no part follows (`Beton ohne:#`).
 *
 * A part that affirms a negated word makes the name unclear, a dropped
 * wrapper label too: `Steel Frame:Beton ohne Steel` is listed, not assigned.
 */
export const nameNegations = (name: string): Negated => toNegated(readParts(name));

/** A name's `:` parts, and a test that keeps the words it does not exclude: `Stahlbeton ohne Bewehrung` has no rebar. */
function readAffirmed(name: string): { texts: string[]; kept: (w: string) => boolean } {
  const reading = readParts(name);
  const negatedWords = toNegated(reading).excluded;
  // Contained too: `ohne Stahl` takes the armierungsstahl of `Stahlbeton`.
  return { texts: reading.texts, kept: (w) => !negatedWords.some((n) => w === n || within(w, n)) };
}

/** Words an authored name affirms in any `:` part, outside its negations: `Beton:mit Bewehrung` affirms bewehrung. */
export function nameAffirms(name: string): string[] {
  const { texts, kept } = readAffirmed(name);
  return [...affirmedBy(texts, kept)];
}

const impliedBy = (t: string) => impliedIn(t, matchConcepts(t).keys);

/** The words a name implies outside its negations: armierungsstahl for `Stahlbeton` or `Beton, bewehrt`, none for `Stahlbeton ohne Bewehrung`. */
export function nameImplies(name: string): string[] {
  const { texts, kept } = readAffirmed(name);
  return [...new Set(texts.flatMap(impliedBy))].filter(kept);
}

function readParts(name: string): PartsReading {
  const { text, parts, kept } = cleaning(name);
  if (parts.length === 1) return readAlone(text);
  const readings = parts.map(read);
  // With no part kept, the cleaned text is the whole name: what it swallows
  // across `:` counts. Its exclusions there do not, beyond the dangling carry below.
  const clean = kept === -1 ? read(text) : readings[kept];
  const excluded = new Set(readings.flatMap((r) => r.excluded));
  const synonyms = readings.flatMap((r) => r.synonyms);
  // Parts joined by a dangling keyword affirm only as one text (`Holz ohne: Steel` affirms no steel),
  // and a carried part affirms nothing even when it carries on (`A ohne:B ohne:C` affirms no B).
  const joined = new Map<number, { both: string; tail: string }>();
  const carried = new Set<number>();
  let unclear = clean.unclear || readings.some((r) => r.unclear);
  // Backwards, so `next` is the first part after j that counts (a stripped `#1234567` leaves `#`).
  for (let j = parts.length - 1, next = parts.length; j >= 0; j--) {
    const r = readings[j];
    if (r.dangling && next === parts.length) unclear = true;
    if (r.open && next < parts.length) {
      if (kept === next || (kept === -1 && !r.dangling)) unclear = true;
      else if (r.dangling) {
        // Read the two parts as one, so `ohne Putz und:Farbe` splits as in one
        // part. Trailing marks go first: `ohne,` + `Putz` must not read `ohne, Putz`.
        const both = `${trimEndWhile(parts[j], nonWord)} ${parts[next]}`;
        const c = read(both);
        for (const t of c.excluded) excluded.add(t);
        synonyms.push(...c.synonyms);
        // Carried itself, the part affirms only past its own keyword: `Putz ohne:Farbe, Bewehrung` affirms Bewehrung.
        joined.set(j, { both, tail: `${r.tail} ${parts[next]}` });
        carried.add(next);
        // Still dangling after the join (`ohne:und`) is unclear, unless the next part carries for itself (`ohne:Putz ohne:Farbe`).
        unclear ||= c.unclear || (c.dangling && !readings[next].dangling);
      }
    }
    if (COUNTS.test(parts[j])) next = j;
  }
  const texts = [
    ...parts.filter((_, i) => !joined.has(i) && !carried.has(i)),
    ...[...joined].map(([from, { both, tail }]) => (carried.has(from) ? tail : both)),
  ];
  return { excluded: [...excluded], synonyms, swallowed: clean.swallowed, unclear, texts };
}

export interface SynonymConcept {
  /** Alternative KBOB terms, each as tokens. */
  terms: readonly string[][];
  /** The family word every alternative of several contains (`holz` for `wood`), which also covers the concept. */
  shared?: string;
  /** The key's own words (`beton`), which name the concept too. */
  words: readonly string[];
}

interface SynonymExpansion {
  /** One entry per matched key. */
  concepts: SynonymConcept[];
  /** The keys explain every authored token: the name is a known generic term. */
  complete: boolean;
}

const FAMILIES = [...new Set(Object.values(FAMILY))];

// Longest key first. Separators collapse to one space on both sides, so
// `Dämmung - weich` meets the `daemmung weich` key.
const SYNONYM_KEYS = Object.entries(SYNONYMS)
  .sort(([a], [b]) => b.length - a.length)
  .map(([key, names]) => {
    const words = spaced(key);
    const start = IN_COMPOUND.has(key) ? '' : ' ';
    const end = WHOLE_WORD.has(key) ? ' ' : '';
    // Consumes every occurrence, adjacent ones too (`stahl stahl`): the lookarounds leave the spaces between them.
    const all = new RegExp(`${start && '(?<= )'}${words}${end && '(?= )'}`, 'g');
    const terms = names.map(tokens);
    // A lone term names its family itself; alternatives may share one (`holz` in every TIMBER term).
    const shared = terms.length > 1 ? FAMILIES.find((f) => terms.every((t) => t.some((w) => w.includes(f)))) : undefined;
    // What the key affirms: a lone term and the family word all its alternatives share; `implies` what it has besides.
    const affirms = [...(terms.length === 1 ? terms[0] : []), ...(shared ? [shared] : [])];
    return {
      needle: start + words + end,
      all,
      /** The key when it is one word, which must head a negated compound to count there. */
      word: words.includes(' ') ? undefined : words,
      concept: { terms, shared, words: tokens(key) },
      /** What a negation of the key rules out. */
      excludes: [...terms, ...(ALSO_EXCLUDES[key] ?? []).map(tokens)].map((t) => t.join(' ')),
      family: FAMILY[key], phraseFamily: PHRASE_FAMILY[key],
      affirms,
      implies: IMPLIES[key] ?? [],
    };
  });

/** Padded text has a space at both ends, so the head's neighbours always exist. */
const isLetter = (ch: string) => ch >= 'a' && ch <= 'z';

/** Affirmed words, one space apart and at both ends, as {@link SYNONYM_KEYS} expects. */
const padded = (name: string) => ` ${spaced(affirmed(name))} `;

/**
 * Terms of the keys that start in the negated head word (`cast in situ`;
 * only `bewehrung`, which heads it, in `Stahlbetonbewehrung`), so a word the
 * negation only swallowed adds none (`ohne Putz / cast in situ`). A matched
 * key is blanked to keep positions, so its leftover (`beton` of `Betonbewehrung`)
 * still reads as a word; only the `headedBy` check on one-word keys rejects it.
 */
function headSynonyms(item: string, head: string): string[] {
  const text = padded(item);
  // The head as a whole word, found without building a regex from the name.
  let at = text.indexOf(head);
  while (at !== -1 && (isLetter(text[at - 1]) || isLetter(text[at + head.length]))) at = text.indexOf(head, at + 1);
  if (at < 0) return [];
  let from = text.slice(at - 1);
  // A key must start inside the head word; a digit-glued `Putz200Concrete` ends it at `putz`.
  const headEnd = 1 + head.length;
  const out = new Set<string>();
  for (const { needle, word, excludes, family } of SYNONYM_KEYS) {
    const k = from.indexOf(needle);
    // A one-word key must head the word: `Stahlbetonbewehrung`, not the modifier of `Bewehrungsmatten`.
    if (k === -1 || k >= headEnd || (word !== undefined && !headedBy(head, word))) continue;
    for (const t of excludes) out.add(t);
    if (family) out.add(family);
    from = from.slice(0, k) + ' '.repeat(needle.length) + from.slice(k + needle.length);
  }
  return [...out];
}

/** Keys found in a name, and the text they leave. */
function matchConcepts(name: string): { keys: (typeof SYNONYM_KEYS)[number][]; rest: string } {
  let rest = padded(name);
  const keys: (typeof SYNONYM_KEYS)[number][] = [];
  for (const key of SYNONYM_KEYS) {
    const { needle, all } = key;
    if (!rest.includes(needle)) continue;
    keys.push(key);
    // A matched key consumes its text, so the generic `rigid insulation`
    // inside `semi-rigid insulation` adds nothing of its own.
    // A mark, not a space, so what a compound leaves (`beton` of `Betonbewehrung`) forms no whole word of its own.
    rest = rest.replace(all, '#');
  }
  return { keys, rest };
}

/** KBOB terms implied by a cleaned name (folded and negations removed here). */
export function expandSynonyms(name: string): SynonymExpansion {
  const { keys, rest } = matchConcepts(name);
  return { concepts: keys.map((k) => k.concept), complete: keys.length > 0 && tokens(rest).length === 0 };
}
