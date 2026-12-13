/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Domain knowledge for matching authored material names to KBOB entries:
 * negation reading, numbers, cross-lingual synonyms and element-type
 * category hints. Ported from the llm-lca-material-match preprocessing.
 */

import { cleaning, COUNTS, fold, ITEM_WORDS, KEYWORDS, scope, trimEndWhile } from './clean.js';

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
 * Folded text with negated descriptors removed: `ohne 10 cm Bewehrung`,
 * `sans l'armature` and `without rebar` describe what a material lacks, so
 * they must not count as a match for it. `ohne Kaschierung, EPS 200` keeps
 * `EPS 200`; without the comma it goes too. The delimiters lean that way on
 * purpose: stripping too much loses precision, too little matches what the
 * material lacks.
 */
export function affirmed(text: string): string {
  return fold(text).replace(NEGATION, ' ');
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
  /** Synonym tokens of the negated words, excluded only where the name does not affirm them (see {@link withSynonyms}). */
  synonyms: string[];
}

/** Words the texts affirm, with the KBOB tokens their synonyms imply. */
const affirmedBy = (texts: readonly string[]) => new Set(texts.flatMap((t) => [...tokens(t), ...synonymTokensFor(t)]));
/** The excluded words plus the negated synonyms the name does not affirm (`Dichtungsbahn ohne EPDM` keeps Dichtungsbahn). */
function withSynonyms(excluded: Iterable<string>, synonyms: readonly string[], affirmed: () => Set<string>): string[] {
  const spared = synonyms.length > 0 ? affirmed() : new Set<string>();
  return [...new Set([...excluded, ...synonyms.filter((t) => !spared.has(t))])];
}

function read(text: string): Reading {
  const folded = fold(text);
  const excluded = new Set<string>();
  const synonyms: string[] = [];
  const swallowed: string[] = [];
  let unclear = false;
  let open = false;
  let dangling = false;
  for (const match of folded.matchAll(NEGATION)) {
    // ['', keyword, text, separator, text, ...]: each text follows its separator.
    const parts = match[0].split(ITEM_BREAK);
    open = match.index + match[0].length === folded.length;
    // The last keyword or conjunction has no object: carried from the next `:`
    // part when open (`dangling`), lost when a mark closed it (`ohne; Putz`).
    const objectless = !WORD_CHAR.test(parts[parts.length - 1]);
    dangling = open && objectless;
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
  return { excluded: [...excluded], swallowed, unclear, open, dangling, synonyms };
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

/** What a name excludes: `Polystyrol (ohne XPS)` rules out every XPS entry. */
export function negated(name: string): Negated {
  const { excluded, swallowed, unclear, dangling, synonyms } = read(name);
  // `Beton ohne`: nothing follows to carry the object from.
  return { excluded: withSynonyms(excluded, synonyms, () => affirmedBy([name])), swallowed, unclear: unclear || dangling };
}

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
 */
export function nameNegations(name: string): Negated {
  const { excluded, synonyms, swallowed, unclear, texts } = readParts(name);
  // What any part affirms spares a negated synonym in every part (`Wall:Dichtungsbahn:ohne EPDM`).
  return { excluded: withSynonyms(excluded, synonyms, () => affirmedBy(texts)), swallowed, unclear };
}

/** Words an authored name affirms in any `:` part, outside its negations: `Beton:mit Bewehrung` affirms bewehrung. */
export const nameAffirms = (name: string): string[] => [...affirmedBy(readParts(name).texts)];

interface PartsReading extends Negated {
  synonyms: string[];
  /** The texts that affirm: parts no dangling keyword carries into, a dangling part read as one with its object. */
  texts: string[];
}

function readParts(name: string): PartsReading {
  const { text, parts, kept } = cleaning(name);
  if (parts.length === 1) {
    const r = read(text);
    // `Beton ohne`: nothing follows to carry the object from.
    return { ...r, unclear: r.unclear || r.dangling, texts: [text] };
  }
  const readings = parts.map(read);
  // With no part kept, the cleaned text is the whole name: what it swallows
  // across `:` counts. Its exclusions there do not, beyond the dangling carry below.
  const clean = kept === -1 ? read(text) : readings[kept];
  const excluded = new Set(readings.flatMap((r) => r.excluded));
  const synonyms = readings.flatMap((r) => r.synonyms);
  // Parts joined by a dangling keyword affirm only as one text (`Holz ohne: Steel` affirms no steel),
  // and a carried part affirms nothing even when it carries on (`A ohne:B ohne:C` affirms no B).
  const joined = new Map<number, string>();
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
        joined.set(j, both);
        carried.add(next);
        // Still dangling after the join (`ohne:und`) is unclear, unless the next part carries for itself (`ohne:Putz ohne:Farbe`).
        unclear ||= c.unclear || (c.dangling && !readings[next].dangling);
      }
    }
    if (COUNTS.test(parts[j])) next = j;
  }
  const texts = [
    ...parts.filter((_, i) => !joined.has(i) && !carried.has(i)),
    ...[...joined].filter(([from]) => !carried.has(from)).map(([, both]) => both),
  ];
  return { excluded: [...excluded], synonyms, swallowed: clean.swallowed, unclear, texts };
}

/** Folded word tokens of 3+ characters, numbers, negated and generic words dropped. `EPS200` reads as `EPS 200`. */
export function tokens(text: string): string[] {
  return affirmed(text)
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 3 && !GENERIC.has(t));
}

/** Authored terms (folded) to German KBOB vocabulary. Longer keys are more specific. */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Dutch
  staal: ['Stahl', 'Stahlprofil'],
  prefab: ['Fertigteil', 'Betonfertigteil'],
  prefabbeton: ['Betonfertigteil'],
  isolatie: ['Daemmung', 'Waermedaemmung'],
  gevel: ['Fassade'],
  ihwg: ['Hochbaubeton'],
  hout: ['Holz'],
  // English
  concrete: ['Beton', 'Hochbaubeton'],
  'cast in situ': ['Ortbeton', 'Hochbaubeton'],
  steel: ['Stahl', 'Stahlprofil'],
  rebar: ['Armierungsstahl'],
  insulation: ['Daemmung', 'Waermedaemmung'],
  'rigid insulation': ['Polystyrol extrudiert', 'XPS', 'EPS'],
  'semi-rigid insulation': ['Glaswolle', 'Steinwolle'],
  'thermal barriers': ['Waermedaemmung'],
  masonry: ['Mauerwerk'],
  brick: ['Backstein', 'Mauerwerk'],
  'concrete block': ['Zementstein', 'Betonstein'],
  plasterboard: ['Gipskartonplatte'],
  plywood: ['Sperrholzplatte'],
  'dimensional lumber': ['Konstruktionsholz', 'Brettschichtholz'],
  lumber: ['Konstruktionsholz'],
  timber: ['Holz', 'Konstruktionsholz'],
  wood: ['Holz'],
  'wood flooring': ['Parkett'],
  sheathing: ['Holzwerkstoff', 'Sperrholzplatte'],
  epdm: ['Dichtungsbahn', 'EPDM'],
  roofing: ['Dachdeckung', 'Dichtungsbahn'],
  'ceramic tile': ['Keramikplatte', 'Steinzeugplatte'],
  glass: ['Glas', 'Flachglas'],
  aluminum: ['Aluminium', 'Aluminiumblech'],
  grout: ['Moertel', 'Zementmoertel'],
  // French
  acier: ['Stahl'],
  bois: ['Holz'],
  verre: ['Glas'],
  // German generic to KBOB specific
  bewehrung: ['Armierungsstahl'],
  'waermedaemmung druckfest': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS'],
  'waermedaemmung weich': ['Glaswolle', 'Steinwolle', 'Weichfaserplatte'],
  'waermedaemmung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS', 'Schaumglas'],
  waermedaemmung: ['Glaswolle', 'Steinwolle', 'Polystyrol expandiert EPS'],
  'daemmung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS', 'Schaumglas'],
  'daemmung weich': ['Glaswolle', 'Steinwolle', 'Weichfaserplatte'],
  'isolierung hart': ['Polystyrol extrudiert XPS', 'Polystyrol expandiert EPS'],
  ortbeton: ['Hochbaubeton'],
  stahlbeton: ['Hochbaubeton'],
  leichtbeton: ['Porenbetonstein', 'Leichtzementstein'],
  trockenbau: ['Gipskartonplatte', 'Gipsfaserplatte'],
  rigips: ['Gipskartonplatte'],
  gipsplatte: ['Gipskartonplatte'],
  naturstein: ['Natursteinplatte'],
  edelstahl: ['Chromstahl', 'Chromnickelstahl'],
  zink: ['Zinkblech', 'Titanzinkblech'],
  aluminium: ['Aluminiumblech'],
  vorfabriziert: ['Betonfertigteil'],
  fertigbeton: ['Betonfertigteil'],
  kies: ['Rundkies', 'Kies'],
  bitumen: ['Dichtungsbahn bituminös'],
  dachdeckung: ['Dichtungsbahn'],
};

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
  .map(([key, terms]) => [key.length <= WHOLE_WORD_MAX ? ` ${spaced(key)} ` : spaced(key), terms.flatMap(tokens)] as const);

/** Padded text has a space at both ends, so the head's neighbours always exist. */
const isLetter = (ch: string) => ch >= 'a' && ch <= 'z';

/** Affirmed words, one space apart and at both ends, as {@link SYNONYM_KEYS} expects. */
const padded = (name: string) => ` ${spaced(affirmed(name))} `;

/**
 * Synonym tokens of the keys that start in the negated head word (`cast in
 * situ`; `stahlbeton` and `bewehrung` in `Stahlbetonbewehrung`), so a word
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
  for (const [needle, terms] of SYNONYM_KEYS) {
    const k = from.indexOf(needle);
    if (k === -1 || k >= headEnd) continue;
    for (const t of terms) out.add(t);
    from = from.slice(0, k) + ' '.repeat(needle.length) + from.slice(k + needle.length);
  }
  return [...out];
}

/** Tokens of the German KBOB terms implied by a cleaned name (folded here). */
export function synonymTokensFor(name: string): string[] {
  let text = padded(name);
  const out = new Set<string>();
  for (const [needle, terms] of SYNONYM_KEYS) {
    if (!text.includes(needle)) continue;
    for (const t of terms) out.add(t);
    // A matched key consumes its text, so the generic `rigid insulation`
    // inside `semi-rigid insulation` adds nothing of its own.
    text = text.split(needle).join(' ');
  }
  return [...out];
}

/**
 * KBOB code prefixes (main groups) plausible for an IFC entity type. Empty
 * means no hint: generic types such as `IfcBuildingElementProxy` can be anything.
 */
const ELEMENT_TYPE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  IfcWall: ['01', '02', '03', '04', '07', '10'],
  IfcSlab: ['01', '03', '04', '07', '09', '10', '11'],
  IfcBeam: ['01', '06', '07'],
  IfcColumn: ['01', '06', '07'],
  IfcFooting: ['00', '01'],
  IfcPile: ['00', '01'],
  IfcRamp: ['01', '03', '11'],
  IfcRoof: ['01', '03', '07', '09', '10'],
  IfcWindow: ['03', '05'],
  IfcDoor: ['05', '12'],
  IfcCurtainWall: ['05', '06'],
  IfcCovering: ['03', '04', '07', '10', '11'],
  IfcStair: ['01', '03', '07'],
  IfcRailing: ['06'],
  IfcMember: ['06', '07'],
  IfcPlate: ['03', '05', '06'],
};

/** Keyed upper-case: parser stores carry STEP names such as `IFCWALLSTANDARDCASE`. */
const GROUPS_BY_TYPE = new Map(Object.entries(ELEMENT_TYPE_GROUPS).map(([type, groups]) => [type.toUpperCase(), groups]));

/** Subtypes that share their supertype's hints, e.g. `IfcWallStandardCase` and `IfcStairFlight`. */
const SUBTYPE_SUFFIX = /(STANDARDCASE|ELEMENTEDCASE|FLIGHT)$/;

export function groupHintsFor(ifcType: string | undefined): readonly string[] {
  if (!ifcType) return [];
  const type = ifcType.toUpperCase();
  return GROUPS_BY_TYPE.get(type) ?? GROUPS_BY_TYPE.get(type.replace(SUBTYPE_SUFFIX, '')) ?? [];
}
