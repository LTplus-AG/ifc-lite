/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Domain knowledge for matching authored material names to KBOB entries:
 * negation reading, numbers and cross-lingual synonyms (element-type hints
 * are in hints.ts). Ported from the llm-lca-material-match preprocessing.
 */

import { cleaning, COUNTS, fold, ITEM_WORDS, KEYWORDS, scope, trimEndWhile } from './clean.js';
import { cancelsImplied, IMPLIED_BY_WORD, IMPLIES, SYNONYMS } from './synonyms.js';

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
 * Words that name no material (`ab Werk`, articles, units): matching on them
 * would pair unrelated entries. The two-letter ones only matter to the short
 * negated word check in `read`, since tokens are 3+ letters.
 */
const GENERIC = new Set([
  'la', 'le', 'de', 'du', 'un', 'en', 'au', 'il', 'lo', 'di', 'da', 'an', 'of', 'im', 'am', 'zu', 'cm', 'mm', 'dm',
  'gli', 'una', 'uno', 'del', 'dei', 'della', 'dello', 'degli',
  'material', 'materials', 'materiau', 'materiaux', 'werk', 'und', 'mit', 'fuer', 'pour', 'avec',
  'the', 'any', 'les', 'une', 'des', 'der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'einen', 'aucun', 'aucune', 'jede', 'jeder', 'jedes',
]);

/** Terms spelling out an excluded abbreviation (KBOB `Polystyrol extrudiert, JACKODUR EVO`); `ohne EPS` keeps `Perlite expansée`. */
const SPELLED_OUT: Readonly<Record<string, readonly string[]>> = { xps: ['polystyrol extrudiert', 'polystyrene extrude'], eps: ['polystyrol expandiert', 'polystyrene expanse'] };
/** Abbreviations product names glue into compounds (`XPSDämmplatte`), too short for plain containment. */
export const ABBREVIATIONS: ReadonlySet<string> = new Set(Object.keys(SPELLED_OUT));

/** `ni` opens a negation only as `ni X ni Y`. Without `sans` it may still be nickel, so {@link negated} only calls it unclear. */
const FRENCH = String.raw`sans|ni(?![a-z])(?=${scope(true)}?(?<![a-z])ni(?![a-z]))`;
const NEGATION = new RegExp(String.raw`(?<![a-z0-9])(?:(?:${KEYWORDS})(?![a-z])${scope(false)}|(?:${FRENCH})(?![a-z])${scope(true)})`, 'gs');
/**
 * Splits a negation into items, keeping the separator: a repeated negation
 * (`und ohne`, French `ni`) starts a sure item, a plain conjunction an
 * unclear one.
 */
const ITEM_BREAK = new RegExp(String.raw`(?<![a-z])(${ITEM_WORDS})(?![a-z])`);
const SURE_BREAK = new RegExp(String.raw`^(?:${KEYWORDS}|sans|nor|noch)$`);
const sureBreak = (sep: string, opener: string) => (sep === 'ni' ? opener === 'sans' : SURE_BREAK.test(sep));

/**
 * Case joins split a word before folding: a word of 3+ letters into a capital
 * (`SwissporEPS`, `BetonBewehrt`, not `TiZn`), and a known abbreviation into
 * a capitalised word (`XPSBox`, not `XPSplatte`, which glued() reads whole). */
const CAPITAL = /\p{Lu}/u;
function unglued(text: string): string {
  return text.replace(/(?<=\p{L}\p{L}\p{Ll})(?=\p{Lu})/gu, ' ').replace(/(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu, (_, at: number, s: string) => {
    let from = at;
    while (from > 0 && CAPITAL.test(s[from - 1])) from--;
    return ABBREVIATIONS.has(s.slice(from, at).toLowerCase()) ? ' ' : '';
  });
}

// Every reader folds after the case split, so they all see the same words.
const folded = (text: string) => fold(unglued(text));

/**
 * Folded text with negated descriptors removed: `ohne 10 cm Bewehrung`,
 * `sans l'armature` and `without rebar` describe what a material lacks, so
 * they must not count as a match for it. `ohne Kaschierung, EPS 200` keeps
 * `EPS 200`; without the comma it goes too. The delimiters lean that way on
 * purpose: stripping too much loses precision, too little matches what the
 * material lacks.
 */

export function affirmed(text: string): string {
  return folded(text).replace(NEGATION, ' ');
}

export interface Negated {
  /** Terms the name says it lacks, with the KBOB tokens their synonyms imply; a term of several words needs them all. */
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
  /** Synonym tokens of the negated words, excluded only where the name does not affirm them (see {@link withSynonyms}). */
  synonyms: string[];
}

/**
 * Words a text implies (`Stahlbeton`, `bewehrt`: rebar). A denial or a fibre
 * right before an implying word cancels it across spaces or one unspaced hyphen or dash only:
 * `nicht bewehrt` and `GFK-bewehrt`, never `nicht, bewehrt` or `nicht 200 bewehrt`.
 */
function impliedIn(t: string, keys: readonly (typeof SYNONYM_KEYS)[number][]): string[] {
  // Words at even indices, separators between them; a negation becomes a boundary.
  const pieces = folded(t).replace(NEGATION, ',').split(/([^a-z]+)/);
  const cancelled = (i: number) => i >= 2 && /^(?:[ \t\u00a0]+|[-\u00ad\u2010-\u2015\u2212])$/u.test(pieces[i - 1]) && cancelsImplied(pieces[i - 2]);
  return [...pieces.flatMap((w, i) => (i % 2 === 0 && !cancelled(i) ? IMPLIED_BY_WORD.get(w) ?? [] : [])), ...keys.flatMap((k) => k.implies)];
}

/** Words the texts affirm, with the KBOB tokens their synonyms imply and the implied words `implied` admits. */
const affirmedBy = (texts: readonly string[], implied: (w: string) => boolean) =>
  new Set(texts.flatMap((t) => {
    const keys = keysIn(t);
    return [...tokens(t), ...keys.flatMap((k) => k.terms), ...impliedIn(t, keys).filter(implied)];
  }));

/** Containment needs at least this many characters on the shorter side. */
export const MIN_CONTAINED = 4;

/** `inner` is part of the compound `outer` (`beton` in `hochbaubeton`). */
export const within = (outer: string, inner: string): boolean => inner.length >= MIN_CONTAINED && outer.includes(inner);

/**
 * The excluded words plus the negated synonyms the name does not affirm,
 * alone or as the head of a compound: `Dichtungsbahn ohne EPDM` and
 * `Kunststoffdichtungsbahnen ohne EPDM` keep Dichtungsbahn; `Stahlbeton
 * without steel` keeps `stahl` excluded.
 */
function withSynonyms(excluded: Iterable<string>, synonyms: readonly string[], affirmed: () => Set<string>): string[] {
  const spared = synonyms.length > 0 ? [...affirmed()] : [];
  return [...new Set([...excluded, ...synonyms.filter((w) => !spared.some((t) => headedBy(t, w)))])];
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
 * (`Wall:Dichtungsbahn:ohne EPDM`). A name that negates a word it affirms
 * (`EPDM ohne EPDM`) is unclear: which one holds is a guess.
 */
function toNegated({ excluded, synonyms, swallowed, unclear, texts }: PartsReading): Negated {
  // Negating a word any part affirms (`Steel without steel`) spares nothing; a contradicting wrapper label is a guess too.
  const words = new Set(texts.flatMap(tokens));
  const self = excluded.some((w) => words.has(w));
  // Implied words only say what the name has, so they spare nothing.
  return { excluded: withSynonyms(excluded, synonyms, self ? () => new Set() : () => affirmedBy(texts, () => false)), swallowed, unclear: unclear || self };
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

const impliedBy = (t: string) => impliedIn(t, keysIn(t));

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

/** Folded word tokens of 3+ characters, numbers, negated and generic words dropped. `EPS200` reads as `EPS 200`. */
const isToken = (t: string): boolean => t.length >= 3 && !GENERIC.has(t);

export function tokens(text: string): string[] {
  return affirmed(text).split(/[^a-z]+/).filter(isToken);
}

function spaced(text: string): string {
  return text.replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Keys this short only match whole words: `hout` must not fire inside `Schoutafel`. */
const WHOLE_WORD_MAX = 4;

// Longest key first. Separators collapse to one space on both sides, so
// `Dämmung - weich` meets the `daemmung weich` key; longer keys also match
// inside compounds (`stahlbeton` in `Leichtstahlbeton`).
const SYNONYM_KEYS = Object.entries(SYNONYMS)
  .sort(([a], [b]) => b.length - a.length)
  .map(([key, terms]) => {
    const words = spaced(key);
    return {
      needle: key.length <= WHOLE_WORD_MAX ? ` ${words} ` : words,
      /** The key when it is one word, which must head a negated compound to count there. */
      word: words.includes(' ') ? undefined : words,
      terms: terms.flatMap(tokens),
      implies: IMPLIES[key] ?? [],
    };
  });

/** Padded text has a space at both ends, so the head's neighbours always exist. */
const isLetter = (ch: string) => ch >= 'a' && ch <= 'z';

/** Affirmed words, one space apart and at both ends, as {@link SYNONYM_KEYS} expects. */
const padded = (name: string) => ` ${spaced(affirmed(name))} `;

/**
 * Synonym tokens of the keys that start in the negated head word (`cast in
 * situ`; only `bewehrung`, which heads it, in `Stahlbetonbewehrung`), so a word
 * the negation only swallowed adds none (`ohne Putz / cast in situ`). As in
 * {@link synonymTokensFor}, a matched key consumes its text.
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
  for (const { needle, word, terms } of SYNONYM_KEYS) {
    const k = from.indexOf(needle);
    // A one-word key must head the word: `Stahlbetonbewehrung`, not the modifier of `Bewehrungsmatten`.
    if (k === -1 || k >= headEnd || (word !== undefined && !headedBy(head, word))) continue;
    for (const t of terms) out.add(t);
    from = from.slice(0, k) + ' '.repeat(needle.length) + from.slice(k + needle.length);
  }
  return [...out];
}

/** The synonym keys in a cleaned name (folded here). */
function keysIn(name: string): (typeof SYNONYM_KEYS)[number][] {
  let text = padded(name);
  const found = [];
  for (const key of SYNONYM_KEYS) {
    if (!text.includes(key.needle)) continue;
    found.push(key);
    // A matched key consumes its text, so the generic `rigid insulation`
    // inside `semi-rigid insulation` adds nothing of its own.
    text = text.split(key.needle).join(' ');
  }
  return found;
}

/** Tokens of the German KBOB terms implied by a cleaned name (folded here). */
export const synonymTokensFor = (name: string): string[] => [...new Set(keysIn(name).flatMap((k) => k.terms))];
