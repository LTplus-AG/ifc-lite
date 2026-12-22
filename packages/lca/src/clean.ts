/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cleanup of authored material names: case and accent folding, authoring-tool noise, `:` wrappers. */

import { ABBREVIATIONS, IMITATION_WORDS, IMITATIONS, STONE_WORDS } from './synonyms.js';

/** Lowercase and fold umlauts and accents to ASCII, so `Dämmung` and `Daemmung` compare equal. */
function fold(text: string): string {
  // One NFD pass handles precomposed and decomposed input alike: a vowel plus
  // a combining diaeresis becomes the German `ae`/`oe`/`ue`, other marks drop.
  return text
    .normalize('NFD')
    .toLowerCase()
    .replace(/([aou])̈/g, '$1e')
    .replace(/ß/g, 'ss')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Splits a known abbreviation off a case-joined word: `SwissporEPS`, `EcoXPS`,
 * `XPSBox`, `PerimeterXPSPlatte`. `XPSplatte` stays whole (glued() reads it), and
 * so does a German compound (`StahlBeton`), whose keys need it whole.
 */
function unglued(text: string): string {
  // NFC first, so a decomposed accent before the abbreviation still counts as a letter.
  return text.normalize('NFC').replace(/\p{Lu}+/gu, (run: string, at: number, s: string) => {
    const capitalised = LOWER.test(s[at + run.length] ?? '');
    const abbreviation = capitalised ? run.slice(0, -1) : run;
    if (!ABBREVIATIONS.has(abbreviation.toLowerCase())) return run;
    return (at > 0 && LETTER.test(s[at - 1]) ? ' ' : '') + abbreviation + (capitalised ? ` ${run.slice(-1)}` : '');
  });
}
const LOWER = /\p{Ll}/u;
const LETTER = /\p{L}/u;

// Every reader folds after the abbreviation split, so they all see the same words.
export const folded = (text: string) => fold(unglued(text));

/** An authored type mark such as `T-01` or `IW 175`. Two other letters may name a material (`PU 20`). */
export const TYPE_MARK = /(?<![\p{L}\d.])(?:[A-Z]-\d{1,4}|(?:IW|AW|TW)[- ]?\d{1,4})(?![\p{L}\d])/gu;

const MATERIAL_STEMS = ['beton', 'holz', 'stahl', 'gips', 'glas', 'daemm', 'isolier'];
/** A part with a word or a `;` counts when a negation runs across `:`; marks alone (`#`) do not. */
export const COUNTS = /[\p{L}\p{N};]/u;
/** Negation keywords, shared with the negation reader. */
export const KEYWORDS = 'ohne|without|senza|kein|keine|keinen|keiner|keinem|keines';
/**
 * Where a negation ends: `;()`, or `,` or a spaced dash between words
 * (`Putz - Kalksandstein`). Next to a number either could be a decimal or
 * a range (`2,5`, `10 - 20`), so there, like every other mark, it continues.
 * A French negation also continues over `, ni` (`sans armature, ni acier`).
 */
const delimiter = (french: boolean) => String.raw`[;()]|(?<=[a-z])(?:\s*,\s*${french ? '(?!ni(?![a-z]))' : ''}|\s+[-–—]\s+)(?=[a-z])`;
export const scope = (french: boolean) => String.raw`(?:(?!${delimiter(french)}).)*`;
/** A keyword negation and its scope, as the negation reader reads it (the `ni … ni` form aside): no stem there names the part's material. */
const NEGATED = new RegExp(String.raw`(?<![a-z0-9])(?:(?:${KEYWORDS})(?![a-z])${scope(false)}|sans(?![a-z])${scope(true)})`, 'gs');
/** Words that open the next item of a negation, shared with the negation reader. */
export const ITEM_WORDS = `${KEYWORDS}|sans|ni|nor|noch|und|oder|and|or|et|ou`;
/** A negation ending on its keyword or a conjunction negates the next part that has a word (`Mauerwerk ohne: Beton`, `sans XPS ni:Glaswolle`). */
const DANGLING = new RegExp(String.raw`(?<![a-z])(?:${ITEM_WORDS})[^\p{L}\p{N}]*$`, 'u');
const dangles = (part: string) => {
  if (!DANGLING.test(part)) return false;
  const last = [...part.matchAll(NEGATED)].at(-1);
  return last !== undefined && last.index + last[0].length === part.length;
};

/** Which `:` parts (folded) a dangling keyword in the part before negates; mark-only parts in between are skipped. */
export function carriedParts(flat: readonly string[]): boolean[] {
  let carries = false;
  return flat.map((p) => {
    const negated = carries;
    if (COUNTS.test(p)) carries = dangles(p);
    return negated;
  });
}
/** A run of element ids (6+ digits) and RGB triples. */
const IDS = /(?:(?:\b\d{6,}\b|\b\d{1,3}-\d{1,3}-\d{1,3}\b)\s*)+/;
const isSpace = (ch: string) => /\s/.test(ch);
const CLOSES: Readonly<Record<string, string>> = { '(': ')', '[': ']' };

/**
 * Without runs of element ids (6+ digits) and RGB triples, and the matched
 * bracket pairs that enclose only them (nested and spaced too), so the name
 * reads as if they were never there: `Beton ohne (1234567) Bewehrung` reads
 * `Beton ohne Bewehrung`. A bracket that also encloses other text stays:
 * `(ohne Putz 1234567)` keeps both.
 */
function dropIds(text: string): string {
  const pieces = text.split(IDS);
  for (let i = 0; i + 1 < pieces.length; i++) {
    const before = pieces[i];
    const after = pieces[i + 1];
    let end = before.length;
    let start = 0;
    // Peel bracket pairs outwards, over spaces: `( (1234567) )`.
    for (;;) {
      let e = end;
      let s = start;
      while (e > 0 && isSpace(before[e - 1])) e--;
      while (s < after.length && isSpace(after[s])) s++;
      if (e === 0 || s === after.length || CLOSES[before[e - 1]] !== after[s]) break;
      end = e - 1;
      start = s + 1;
    }
    pieces[i] = before.slice(0, end);
    pieces[i + 1] = after.slice(start);
  }
  return pieces.join(' ');
}

/** `text` without a trailing run of `ch`. A scan: `/_+$/` is quadratic on a long inner run. */
export function trimEnd(text: string, ch: string): string {
  return trimEndWhile(text, (c) => c === ch);
}

/** `text` without a trailing run of characters `drop` accepts. */
export function trimEndWhile(text: string, drop: (ch: string) => boolean): string {
  let end = text.length;
  while (end > 0 && drop(text[end - 1])) end--;
  return text.slice(0, end);
}

/**
 * An authored name as every matching step reads it: trademark signs dropped (`MDF™`, not NFKC's `MDFTM`), NFKC (`ＰＵ`), without invisible marks (soft hyphen, zero-width space, BOM)
 * or combining marks left over (`M᪰DF`), every dash a hyphen (`Plan‑de‑travail`, `−`), a modifier apostrophe an apostrophe (`dʼ`).
 */
const nfkcDashed = (name: string) => name.replace(/[™℠©]/gu, ' ').normalize('NFKC').replace(/\p{Dash}/gu, '-');
export const normalized = (name: string) =>
  nfkcDashed(name).replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, '').replace(/[\u02b9\u02bc]/gu, "'");
/**
 * Characters a name may hold for a decisive pick, after NFKC with every dash a hyphen: printable ASCII, the letters of German,
 * French, Italian, Spanish, Danish, Norwegian and Swedish, `λ` and `µ`, common quotes and
 * apostrophes, and the unit and tolerance signs `°×·±®≤≥⁄`. Anything else, an
 * invisible or format character, a combining mark, a symbol or another script, may hide a key or another material.
 */
const OUTSIDE = /[^\x20-\x7e\täöüßẞÄÖÜàâæçéèêëîïôœùûÿÀÂÆÇÉÈÊËÎÏÔŒÙÛŸáíóúìòñÑåøÅØÁÍÓÚÌÒλμʹʼ‘’“”„«»°×·±®≤≥⁄]/u;
/** Whether an authored name holds a character outside {@link OUTSIDE}'s closed set (`бетон`, `M̶D̶F̶`, `🅟🅤`, `Bew\ufff9ehrung`). */
export const outsideCharset = (name: string) => OUTSIDE.test(nfkcDashed(name));

/**
 * Strip authoring-tool noise: leading/trailing underscores, a `_wg` suffix,
 * short tool prefixes (`f2_`, `h2_`, `DD `, `AT_`), element ids of 6+
 * digits, RGB triples like `140-100-70`, and the `Floor:...:id` wrapper.
 */
export function cleanMaterialName(name: string): string {
  return cleaning(name).text;
}

interface Cleaned {
  /** The cleaned name. */
  text: string;
  /** The `:` parts it came from, before the wrapper was dropped. */
  parts: string[];
  /** Index of the part kept as the name, or -1 when it kept them all. */
  kept: number;
}

export function cleaning(name: string): Cleaned {
  let q = trimEnd(name.trim().replace(/^_+/, ''), '_').trim();
  q = q.replace(/[_ ]wg$/i, '');
  q = q.replace(/^([a-z]\d?_|dd[_ ]|at_)/i, '');
  // Underscores first: `\b` does not separate `_` from a digit.
  q = q.replace(/_/g, ' ');
  q = dropIds(q);
  const parts = q.split(':');
  const flat = parts.length > 1 ? parts.map(folded) : [];
  const carried = carriedParts(flat);
  const kept = flat.findIndex((p, i) => {
    // A part a dangling keyword negates is never kept: the reader joins it to that keyword.
    const affirmed = carried[i] ? '' : p.replace(NEGATED, '');
    return MATERIAL_STEMS.some((s) => affirmed.includes(s));
  });
  if (kept !== -1) q = parts[kept];
  q = q.replace(/\s+/g, ' ').trim();
  return { text: q || name, parts, kept };
}

const LOOK_WORD = new RegExp(String.raw`(?<!\p{L})(?:${IMITATION_WORDS.join('|')})`, 'u');
const IMITATION = new RegExp(IMITATIONS.join('|'), 'u');
/** A negation keyword and the one word after it, spaces only between: `ohne, Dekor` ends the negation at the comma. */
const NEGATED_WORD = new RegExp(String.raw`(?<![a-z0-9])(?:${KEYWORDS}|sans)\s+\p{L}+`, 'gu');

/**
 * A cleaned stone-look product (`Ceramic tiles granite`, `Arbeitsplatte Granit Dekor`)
 * without the stone it imitates; any other name as it is. A negated look is
 * none: `Natursteinplatte ohne Dekor` is the stone.
 */
export function withoutImitatedStone(cleaned: string): string {
  // Only the word right after the keyword: `ohne Fase Dekor` is still a look.
  const flat = folded(cleaned).replace(NEGATED_WORD, ' ').replace(/[^\p{L}]+/gu, ' ');
  const look = IMITATION.test(flat) || LOOK_WORD.test(flat);
  return look ? cleaned.replace(STONE_WORDS, ' ').replace(/\s+/g, ' ').trim() : cleaned;
}

/** The name as the lexical matcher reads it: cleaned, a stone look without its stone. */
export const lexicalName = (name: string) => withoutImitatedStone(cleanMaterialName(name));

/** Whether `name` qualifies binder `word`, every time, as one of `entryNames` does (`colle UF` of KBOB's MDF, not a bare `MDF colle`). */
export function qualifiedAlike(name: string, word: string, entryNames: readonly string[]): boolean {
  const uses = [...folded(name).matchAll(new RegExp(`(?<!\\p{L})${word}(?!\\p{L})(?:[^\\p{L}]+(\\p{L}+))?`, 'gu'))];
  const alike = (next: string | undefined) => next !== undefined &&
    entryNames.some((n) => new RegExp(`(?<!\\p{L})${word}[^\\p{L}]+${next}(?!\\p{L})`, 'u').test(folded(n)));
  return uses.length > 0 && uses.every((u) => alike(u[1]));
}
