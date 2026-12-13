/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Domain knowledge for matching authored material names to KBOB entries:
 * naming-noise cleanup, cross-lingual synonyms and element-type category
 * hints. Ported from the llm-lca-material-match preprocessing.
 */

/** Lowercase and fold umlauts and accents to ASCII, so `Dämmung` and `Daemmung` compare equal. */
export function fold(text: string): string {
  // One NFD pass handles precomposed and decomposed input alike: a vowel plus
  // a combining diaeresis becomes the German `ae`/`oe`/`ue`, other marks drop.
  return text
    .normalize('NFD')
    .toLowerCase()
    .replace(/([aou])̈/g, '$1e')
    .replace(/ß/g, 'ss')
    .replace(/[̀-ͯ]/g, '');
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** A part with a word or a `;` counts when a negation runs across `:`; marks alone (`#`) do not. */
const COUNTS = /[\p{L}\p{N};]/u;
/** The second number of a range, with an optional length unit: `20`, `20 mm`. */
const RANGE_END = /^\s*\d+(?:[.,]\d+)?(?:\s*(?:mm|cm|m))?\s*$/;

const MATERIAL_STEMS = ['beton', 'holz', 'stahl', 'gips', 'glas', 'daemm', 'isolier'];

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

/**
 * Where a negation ends: `;()`, or `,` or a spaced dash between words
 * (`Putz - Kalksandstein`). Next to a number either could be a decimal or
 * a range (`2,5`, `10 - 20`), so there, like every other mark, it continues.
 * A French negation also continues over `, ni` (`sans armature, ni acier`).
 */
const delimiter = (french: boolean) => String.raw`[;()]|(?<=[a-z])(?:\s*,\s*${french ? '(?!ni(?![a-z]))' : ''}|\s+[-–—]\s+)(?=[a-z])`;
const scope = (french: boolean) => String.raw`(?:(?!${delimiter(french)}).)*`;
const KEYWORDS = 'ohne|without|senza|kein|keine|keinen';
/** `ni` opens a negation only as `ni X ni Y`. Without `sans` it may still be nickel, so {@link negated} only calls it unclear. */
const FRENCH = String.raw`sans|ni(?![a-z])(?=${scope(true)}?(?<![a-z])ni(?![a-z]))`;
const NEGATION = new RegExp(String.raw`(?<![a-z0-9])(?:(?:${KEYWORDS})(?![a-z])${scope(false)}|(?:${FRENCH})(?![a-z])${scope(true)})`, 'g');
/**
 * Splits a negation into items, keeping the separator: a repeated negation
 * (`und ohne`, French `ni`) starts a sure item, a plain conjunction an
 * unclear one.
 */
const ITEM_BREAK = new RegExp(String.raw`(?<![a-z])(${KEYWORDS}|sans|ni|nor|noch|und|oder|and|or|et|ou)(?![a-z])`);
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
function affirmed(text: string): string {
  return fold(text).replace(NEGATION, ' ');
}

export interface Negated {
  /** Tokens of what the name says it lacks, with the KBOB tokens their synonyms imply. */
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
}

function read(text: string): Reading {
  const folded = fold(text);
  const excluded = new Set<string>();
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
        const rangeEnd = RANGE_END.test(item) && i > 1 && !sureBreak(parts[i], opener) && /\d\s*$/.test(parts[i - 1]);
        if (WORD_CHAR.test(item) && !rangeEnd) unclear = true;
        continue;
      }
      swallowed.push(...rest);
      // `ohne PU Schaum`: the negated word is too short to be the head.
      const first = /[a-z]+/.exec(parts[i + 1])?.[0];
      const shortFirst = first !== head && first?.length === 2 && !GENERIC.has(first);
      if (rest.length > 0 || shortFirst || !sureBreak(parts[i], opener)) unclear = true;
      if (sansless) continue;
      for (const t of [head, ...synonymTokensFor(parts[i + 1])]) excluded.add(t);
    }
  }
  return { excluded: [...excluded], swallowed, unclear, open, dangling };
}

/** What a name excludes: `Polystyrol (ohne XPS)` rules out every XPS entry. */
export function negated(name: string): Negated {
  const { excluded, swallowed, unclear, dangling } = read(name);
  // `Beton ohne`: nothing follows to carry the object from.
  return { excluded, swallowed, unclear: unclear || dangling };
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
  const { text, parts, kept } = cleaning(name);
  if (parts.length === 1) return negated(text);
  const readings = parts.map(read);
  // With no part kept, the cleaned text is the whole name: what it swallows
  // across `:` counts. Its exclusions there do not, beyond the dangling carry below.
  const clean = kept === -1 ? read(text) : readings[kept];
  const excluded = new Set(readings.flatMap((r) => r.excluded));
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
        const c = read(`${trimEndWhile(parts[j], (ch) => !WORD_CHAR.test(ch))} ${parts[next]}`);
        for (const t of c.excluded) excluded.add(t);
        // Still dangling after the join (`ohne:und`) is unclear, unless the next part carries for itself (`ohne:Putz ohne:Farbe`).
        unclear ||= c.unclear || (c.dangling && !readings[next].dangling);
      }
    }
    if (COUNTS.test(parts[j])) next = j;
  }
  return { excluded: [...excluded], swallowed: clean.swallowed, unclear };
}

/** Folded word tokens of 3+ characters, numbers, negated and generic words dropped. `EPS200` reads as `EPS 200`. */
export function tokens(text: string): string[] {
  return affirmed(text)
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 3 && !GENERIC.has(t));
}

export interface NameNumber {
  /** Canonical decimal: `12,5` and `12.50` give `12.5`. */
  value: string;
  /** The same length in mm when a length unit follows (`25cm` gives `250`). */
  mm?: string;
}

const MM_PER: Record<string, number> = { mm: 1, cm: 10, m: 1000 };
const canonical = (n: number): string => String(Number(n.toFixed(6)));

/**
 * Numbers in a name. Spacing does not matter (`EPS200` and `EPS 200` give
 * `200`); `m2`, `m3` and `co2` are units, not numbers.
 */
export function numbers(text: string): NameNumber[] {
  const found = affirmed(text)
    .replace(/(?<![a-z])(?:m[23]|co2)(?![a-z0-9])/g, ' ')
    .matchAll(/(\d+(?:[.,]\d+)?)(?:\s*(mm|cm|m)\b)?/g);
  return [...found].map(([, raw, unit]) => {
    const n = Number(raw.replace(',', '.'));
    const value = canonical(n);
    return unit ? { value, mm: canonical(n * MM_PER[unit]) } : { value };
  });
}

/**
 * Without element ids (6+ digits) and RGB triples, and the brackets around
 * them, so the name reads as if they were never there: `Beton ohne (1234567)
 * Bewehrung` reads `Beton ohne Bewehrung`. Scans instead of `[(]*\d{6,}`,
 * which is quadratic on a long run of brackets.
 */
function dropIds(text: string): string {
  const pieces = text.split(/\b\d{6,}\b|\b\d{1,3}-\d{1,3}-\d{1,3}\b/);
  return pieces
    .map((p, i) => {
      const rest = i > 0 ? trimStartWhile(p, closing) : p;
      return i < pieces.length - 1 ? trimEndWhile(rest, opening) : rest;
    })
    .join(' ');
}

const opening = (ch: string) => ch === '(' || ch === '[' || /\s/.test(ch);
const closing = (ch: string) => ch === ')' || ch === ']' || /\s/.test(ch);

function trimStartWhile(text: string, drop: (ch: string) => boolean): string {
  let start = 0;
  while (start < text.length && drop(text[start])) start++;
  return text.slice(start);
}

/** `text` without a trailing run of `ch`. A scan: `/_+$/` is quadratic on a long inner run. */
export function trimEnd(text: string, ch: string): string {
  return trimEndWhile(text, (c) => c === ch);
}

function trimEndWhile(text: string, drop: (ch: string) => boolean): string {
  let end = text.length;
  while (end > 0 && drop(text[end - 1])) end--;
  return text.slice(0, end);
}

/**
 * Strip authoring-tool noise: leading/trailing underscores, a `_wg` suffix,
 * short tool prefixes (`f2_`, `h2_`, `DD `, `AT_`), element ids of 6+
 * digits, RGB triples like `140-100-70`, and the `Floor:...:id` wrapper.
 */
export function cleanMaterialName(name: string): string {
  return cleaning(name).text;
}

/** The cleaned name, the `:` parts it came from, and which of them it kept (-1: all). */
function cleaning(name: string): { text: string; parts: string[]; kept: number } {
  let q = trimEnd(name.trim().replace(/^_+/, ''), '_').trim();
  q = q.replace(/[_ ]wg$/i, '');
  q = q.replace(/^([a-z]\d?_|dd[_ ]|at_)/i, '');
  // Underscores first: `\b` does not separate `_` from a digit.
  q = q.replace(/_/g, ' ');
  q = dropIds(q);
  const parts = q.split(':');
  const kept = parts.length > 1 ? parts.findIndex((p) => {
    const folded = fold(p);
    return MATERIAL_STEMS.some((s) => folded.includes(s));
  }) : -1;
  if (kept !== -1) q = parts[kept];
  q = q.replace(/\s+/g, ' ').trim();
  return { text: q || name, parts, kept };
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

/** Tokens of the German KBOB terms implied by a cleaned name (folded here). */
export function synonymTokensFor(name: string): string[] {
  let text = ` ${spaced(affirmed(name))} `;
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
