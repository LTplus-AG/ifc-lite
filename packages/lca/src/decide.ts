/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When the lexical matcher's best entry is no answer: a unit beside a binder,
 * a decisive key beside another material, a stone-look product's leftovers.
 * Other matchers are never vetoed.
 */

import type { LcaMaterial } from './dataset.js';
import { cleaning, folded, normalized, outsideCharset, qualifiedAlike, withoutImitatedStone } from './clean.js';
import { expandSynonyms, headedBy, UNITS, within } from './normalize.js';
import { hasUnitlessDimensionChain, slabThicknesses } from './numbers.js';
import { keysNamed } from './score.js';
import { BINDER_HEADS, BINDER_STEMS, BINDER_WORDS, BINDERS, DECISIVE_KEYS, FAMILY, MASONRY_CODES, MASONRY_GROUP, NO_ENTRY_FAMILY, PHRASE_FAMILY, QUALIFIERS, SHORT_QUALIFIERS, STONE_WORDS, SYNONYMS, WORKTOP_PHRASE, WORKTOP_WORD, ID_OR_LEVEL, WRAPPER_WORDS, conflictingWorktop, contradicts, entryForms, formsOf } from './synonyms.js';
import { NEGATION, tokens } from './words.js';

/** Abbreviations that name no material, dotted (`z.B.`, `o.ä.`, `o.ä` at the end): not `P.U. à`, whose `u. a` is a code and a word, nor after a
 * lone letter (`Typ P.U.A.`) (Astra on a28d8566f1, 5442a61500). */
const ABBREVIATED = /(?<![a-z])(?<!(?<![a-z])[a-z]\W*)(?:(?:z\.\s*b|u\.\s*a|d\.\s*h|i\.\s*a)\.|o\.\s*ae(?:\.|$))/g;
/** A thermal conductivity unit, letters that spell nothing (`W/mK`, `W/(m·K)`). */
const CONDUCTIVITY = /(?<!\p{L})w\s*\/\s*\(?\s*m\s*[·.*]?\s*k(?!\p{L})\s*\)?/giu;
/** French `ép.` (épaisseur), also as `ep` before a length (`ep 3 cm`); a bare `EP`, `EP.` or `EP 25 kg` is a code (Opus on a28d8566f1). */
const THICKNESS = new RegExp(String.raw`(?<!\p{L})(?:ép\.?|ep\.?(?=\s*\d+(?:[.,]\d+)?\s*(?:${UNITS})(?![\p{L}\d])))`, 'giu');
/**
 * A type mark as authored: one letter, a dash and a number (`T-01`, `F-02`), or a wall type (`IW 175`, `AW 01`, `TW-3`) (Opus on
 * 715ad158c7). Two other letters before a number may be a material (`PU 20`, `GK 12.5`, `CW 50`); glued ones (`K01`) are no lone letters.
 */
const TYPE_MARK = /(?<![\p{L}\d.])(?:[A-Z]-\d{1,4}|(?:IW|AW|TW)[- ]?\d{1,4})(?![\p{L}\d])/gu;
/** An EGGER texture after its décor (`W1000 ST9`): part of the décor (Astra on bf6aa23f95); not a steel grade (`U100 ST37`). */
const DECOR_TEXTURE = /(\b[WHUF]\d{3,4}\s*)ST(?!(?:33|37|44|52)(?!\d))\d{1,2}(?!\d)/gu;
/**
 * `St` after a number is Stück where it ends a clause, a word (not a letter: `19 St S 235`) or a dimension with a unit follows (`10 St`, `10 St lackiert`, `10 St 12 mm`,
 * `10 St. 2800 × 2070 mm`); anything else may be a steel grade (`St 37`, `19 St 37-2`, `2 St 37.4`, `2 St 37 x 50`) (Astra on 03964789a0,
 * bf6aa23f95).
 */
const LENGTH = String.raw`\d+(?:[.,]\d+)?\s*(?:${UNITS})(?![\p{L}\d])`;
const STUECK = new RegExp(String.raw`(\d\s*)st\.?(?![\p{L}\d])(?=\s*(?:$|[;:,)]|\p{L}{2}|${LENGTH}|\d+(?:[.,]\d+)?\s*[x×]\s*${LENGTH}))`, 'giu');
/** Dimensions glued together (`18mmx1220mmx2440mm`): each `x` its own word, as in `18 mm x 1220 mm`. */
const GLUED_DIMENSION = new RegExp(String.raw`(\d)\s*(${UNITS})?\s*[x×]\s*(?=\d)`, 'giu');
/**
 * A single letter may be a spelled code (`P. U.`, `p.v.c.`, `H-P-L`). Some read plainly whatever stands beside them: a French
 * elision before a word (`l'extérieur`, not `L'U`), a unit after a number (`2 m`, `2kg/m`, `20°C`) and a dimension `x` (`60 cm x 60`). A letter
 * glued to a number is lone too (`2K`, `60P.U.`). Of the rest, two in a row
 * are a code (`Typ P U`, `p=u`, `60 P.U.`); one alone is known as `à`, German `u.`, a type (`Typ A`, `KS-L`), a symbol before `=`
 * or `≤` (`d=30`, `d≤20`) or a fire class (`B-s1, d0`).
 */
const LONE = /(?<![a-z])[a-z](?![a-z0-9])/g;
const KNOWN_BEFORE = /(?:typ|type|variante|klasse|class|ks)\W*$/;
const KNOWN_AFTER = /^(?:\s*[=≤≥<>]|\W*s\d)/;
const LETTER_PAIR = /(?<![a-z])[a-z][^a-z0-9]+[a-z](?![a-z0-9])/;
/** A lone letter next, `x` or a symbol or fire class aside: a unit is no unit beside a spelled code (`2 S U`, not `3 m, d=30`). */
const NEXT_LONE = /^[^a-z0-9]+[a-wyz](?![a-z0-9])(?!\s*=|\W*s\d)/;
const DIMENSION_BEFORE = new RegExp(`(?:\\d|${UNITS})$`);
const plain = (l: string, before: string, after: string) =>
  /[cdjlmnst]/.test(l) && /^['’]\s*[a-z]{2}/.test(after) ||
  l === 'x' && DIMENSION_BEFORE.test(before) && /^\s*\d/.test(after) ||
  /[mltgwnhsv]/.test(l) && /\d(?:\s*[a-z]{1,2}\s*\/)?$/.test(before) && !NEXT_LONE.test(after) ||
  /[cf]/.test(l) && /\d\s*°$/.test(before);
const known = (l: string, before: string, after: string) =>
  l === 'a' || l === 'u' || KNOWN_BEFORE.test(before) || KNOWN_AFTER.test(after);
const lonelyLetter = (flat: string) => {
  const text = flat.replace(ABBREVIATED, ' ');
  let lonely = false;
  // The plain letters out of the way, a pair left is a spelled code (`à l'extérieur` and `2 m x 3 m` are none).
  const others = text.replace(LONE, (l: string, at: number) => {
    const before = text.slice(0, at).trimEnd(), after = text.slice(at + 1);
    if (plain(l, before, after)) return '0';
    lonely ||= !known(l, before, after);
    return l;
  });
  return lonely || LETTER_PAIR.test(others);
};
/**
 * The `:` parts the decision reads (`MDF Holz: mit PVC`, `PU-Kleber: MDF Holz`), not just the one ranking kept, each its own
 * clause so a negation ends with its part (`MDF Holz ohne Lack: mit PVC`).
 */
function clauses(read: string): string[] {
  const { text, parts } = cleaning(read);
  const nonEmpty = parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return nonEmpty.length > 1 ? nonEmpty : [text];
}

const ENDING = '(?:e|en|er|es|em)?$';
const WITHOUT_ENDING = new RegExp(`(?:frei|los)${ENDING}`);
/** A German present participle (`schallabsorbierender`, `feuchtesperrender`), not a binder compound. */
const PRESENT_PARTICIPLE = new RegExp(`end${ENDING}`);
const PARTICIPLES = BINDER_STEMS.map((b) => new RegExp(`${b}t${ENDING}`));
/**
 * A binder word or a compound it ends (`thinbedmortar`, plural too), a German binder head (`klebemoertel`),
 * or one holding a German binder stem (`moertelbett`). Not `mortarboard`,
 * `schallabsorbierender`, `collee` (a laid slab), `moertelfrei` or `vermoertelt`.
 */
export const isBinder = (t: string) =>
  BINDER_WORDS.includes(t) || BINDERS.some((b) => t === b || t === `${b}s` || (t.endsWith(b) || t.endsWith(`${b}s`)) && !PRESENT_PARTICIPLE.test(t)) || BINDER_HEADS.some((b) => headedBy(t, b)) ||
  BINDER_STEMS.some((b, i) => within(t, b) && !WITHOUT_ENDING.test(t) && !PARTICIPLES[i].test(t));
/** `free`, `frei`, `less` or `los` after a binder makes it privative across a dash (`mortar-free`). */
const PRIVATIVE = new Set(['free', 'frei', 'less', 'los']);

/** Whether a key is a family's generic word (`wood`, `holz`), not a product that shares it (`plywood`). */
export const isFamilyKey = (key: string, families: readonly string[]) => families.some((f) => key === f || FAMILY[key] === f);

const STONE_SLAB_NAMES = new Set(SYNONYMS.naturstein.flatMap(tokens));

/**
 * Whether the authored name leaves its best lexical entry `e` undecided. A unit entry
 * (KBOB's masonry, or what a unit, stone or MDF key names) beside a binder may
 * mean the mortar (`Kalksandstein Klebemörtel`, `Granite tiles adhesive`). A
 * decisive key decides only when every other word is a known qualifier
 * ({@link QUALIFIERS}): not `Sand lime brick Steinwolle`, `MDF Sand`. A stone-look product
 * (`Granit Optik Platte`, `Ceramic tiles granite`) is never decided.
 */
export function undecided(
  materialName: string,
  e: { material: LcaMaterial; nameTokens: readonly string[]; lengths: ReadonlySet<string> },
): boolean {
  // A Revit metric family prefix in any part (`Doors:M_Single-Flush`); oak veneer is a veneer (`Eiche furniert`) (Astra and Opus on 03964789a0).
  const read = normalized(materialName).replace(GLUED_DIMENSION, '$1 $2 x ').replace(/(?<=^|:)(\s*)M_(?=\p{L})/gu, '$1')
    .replace(/(?<!\p{L})(?:eiche\s+furniert|furniert\s+eiche)(?!\p{L})/giu, 'furniert')
    // French `plaqué` is veneered, not the `plaque` (slab) folding makes of it: an MDF form, no stone slab.
    .replace(/(?<!\p{L})plaqu[éÉ]e?s?(?!\p{L})/giu, 'veneered');
  const parts = clauses(read);
  const name = parts.join(' ; ');
  // A stone-look product, ranked without its stone, is left to the user: its other words pick too much (`Platte` as OSB).
  if (withoutImitatedStone(name) !== name) return true;
  // `plan de travail` is a worktop only whole: not `Plan de façade`, `Travail du granit`.
  const byPart = parts.map((p) => tokens(p.replace(WORKTOP_PHRASE, WORKTOP_WORD)));
  const metadata = parts.map((part) => ID_OR_LEVEL.test(folded(part)));
  const authoredWords = byPart.flatMap((ws, k) => metadata[k] ? [] : ws);
  const authored = authoredWords.join(' ');
  if (conflictingWorktop(authoredWords) && authored.replace(STONE_WORDS, '') !== authored) return true;
  // Compare the authored thickness with the slab's thickness, even if its name also lists width or length.
  if (e.material.unit === 'm2' &&
    (e.nameTokens.some((word) => STONE_SLAB_NAMES.has(word)) || ['dalle', 'pierre', 'naturelle'].every((w) => e.nameTokens.includes(w)))) {
    const requested = slabThicknesses(parts.map((part, k) => metadata[k] ? '' : part));
    if (requested.length > 0) {
      const names = [e.material.name.de, e.material.name.fr];
      if (e.lengths.size > 0 || names.some(hasUnitlessDimensionChain)) {
        const reference = slabThicknesses(...names.map((name) => name.split(':')));
        if (requested.some((mm) => !reference.includes(mm))) return true;
      }
    }
  }
  const words = byPart.flat(), partOf = byPart.flatMap((ws, k) => ws.map(() => k));
  const concepts = expandSynonyms(name).concepts;
  const units = concepts.filter((c) => DECISIVE_KEYS.has(c.key));
  // A key with no entry (`granit`) reached the entry through its family; the same allowlist applies (`Mastic pour plan de travail en granit`).
  const stems = concepts.filter((c) => c.key in NO_ENTRY_FAMILY);
  const byStem = units.length === 0;
  // Revit's `Compound Ceiling` opening a part is a category, not a filler (`Backstein compound wall` keeps its binder).
  const opens = (i: number) => i === 0 || partOf[i - 1] !== partOf[i];
  const binder = words.map((w, i) => isBinder(w) && !(w === 'compound' && opens(i) && partOf[i + 1] === partOf[i] && /^(?:ceiling|wall|floor)s?$/.test(words[i + 1])));
  // Binders matter here for KBOB masonry reached without a decisive key (`Backstein Klebemörtel`); beside a key, QUALIFIERS rejects them anyway.
  // A binder the entry's own name does not qualify alike (`Panneau de fibres … colle UF`) beside a unit the keys or KBOB's masonry name.
  const masonry = e.material.code.startsWith(MASONRY_GROUP);
  // A completed negation excludes its binder, not a second material after it.
  if (masonry) {
    const [masonryForms] = entryForms(e.material.code, e.nameTokens);
    const unknown = (w: string) => !QUALIFIERS.has(w) && !e.nameTokens.includes(w) && !masonryForms.has(w);
    if (parts.some((p) => {
      const flat = folded(p);
      const [first] = flat.matchAll(NEGATION);
      return first !== undefined && tokens(flat.slice(first.index + first[0].length)).some(unknown);
    })) return true;
  }
  const unit = masonry || units.some((c) => keysNamed([c], e.nameTokens) > 0);
  // A binder and the `free` after it, in one `:` part, say the units come without it (`mortar-free`, not `Mörtel: frei`).
  const without = new Set(words.flatMap((w, i) => (binder[i] && PRIVATIVE.has(words[i + 1]) && partOf[i] === partOf[i + 1] ? [i, i + 1] : [])));
  const entryNames = [e.material.name.de, e.material.name.fr];
  // A binder before every key word is the product itself (`Colle UF pour MDF brut`), however the entry qualifies it.
  const keyWords = new Set([...units, ...stems].flatMap((c) => c.words));
  const first = words.findIndex((w) => keyWords.has(w));
  const leads = (i: number) => i < first;
  const bound = (w: string, i: number) => binder[i] && !without.has(i) && (leads(i) || !qualifiedAlike(name, w, entryNames));
  if (unit && words.some(bound)) return true;
  if (byStem && stems.length === 0) return false;
  // Only the keys that name this entry decide it; another key's words are then unknown (`MDF Granitplatte`, `Granite worktop` without the worktop entry).
  const deciding = byStem ? stems : units.filter((c) => keysNamed([c], e.nameTokens) > 0);
  if (deciding.length === 0) return true;
  // A character outside the closed set may hide another key or material (`M̶D̶F̶ Holz`, `🅟🅤 MDF Platte`, `MDF Holz: ρU`).
  if (outsideCharset(materialName)) return true;
  // KBOB's MDF is UF-bonded; a formaldehyde-free board is another product. `formaldehydfrei` is an unknown word anyway; a negation would drop it.
  if (/formald[eé]h?[iy]d|(?<!\p{L})formol(?!\p{L})/iu.test(read)) return true;
  // `plan de travail` split by marks or digits is no worktop phrase (`plan;de;travail`, `plan;;de`, `plan 2 de`), though the synonyms read it as one.
  if (/(?<!\p{L})plans?\P{L}*[^\p{L}\s-]\P{L}*de(?!\p{L})|(?<!\p{L})de\P{L}*[^\p{L}\s-]\P{L}*travail(?!\p{L})/iu.test(read)) return true;
  // A `:` part without a deciding key must be a wrapper: an id, a level, a Revit category or qualifiers only (`Casework:MDF board:123456`,
  // `EG:MDF Platte`); anything else may be another material (`Granite slab:Marble`) (Opus on 5442a61500).
  const decidingWords = deciding.flatMap((c) => c.words);
  const keyed = byPart.map((ws) => ws.some((w) => decidingWords.includes(w)));
  const level = metadata.map((isMetadata, k) => isMetadata && !keyed[k]);
  // A part of the pick's own forms is no other material either (`MDF 40 mm:lackiert`).
  const forms = byStem ? entryForms(e.material.code, e.nameTokens) : deciding.map((c) => formsOf(c.key));
  const isForm = (w: string) => forms.some((f) => f.has(w));
  if (byPart.some((ws, k) => !keyed[k] && !level[k] && !ws.every((w) => QUALIFIERS.has(w) || WRAPPER_WORDS.has(w) || isForm(w)))) return true;
  // The micro sign is a unit (`80 µm`); an id or level is no code (`Étage B`).
  const flat = folded(parts.filter((_, k) => !level[k]).join(' ; ').replace(DECOR_TEXTURE, '$1').replace(STUECK, '$1').replace(TYPE_MARK, ' ').replace(THICKNESS, ' ').replace(CONDUCTIVITY, ' ').replace(/μ/gu, 'u'));
  if (lonelyLetter(flat)) return true;
  // A two-letter word may be a material code (`PU`, `PE`), not only `mm` or `de`; a negation does not hide it (`ohne Mörtel PU`).
  const ownShort = (t: string) => entryNames.some((n) => new RegExp(`(?<![a-z])${t}(?![a-z])`).test(folded(n)));
  if (flat.split(/[^a-z]+/).some((t) => t.length === 2 && !SHORT_QUALIFIERS.has(t) && !(masonry && MASONRY_CODES.has(t)) && !isForm(t) && !ownShort(t))) return true;
  // The words the deciding keys do not name, each key word once (`Sand lime brick jointing sand` keeps a `sand`).
  const unitWords = [...decidingWords];
  const rest = words.flatMap((w, i) => {
    if (without.has(i) || level[partOf[i]]) return [];
    const at = unitWords.indexOf(w);
    if (at >= 0) unitWords.splice(at, 1);
    return at < 0 ? [[w, i] as const] : [];
  });
  const families = deciding.map((c) => PHRASE_FAMILY[c.key] ?? NO_ENTRY_FAMILY[c.key]).filter((f) => f !== undefined);
  // A whole word of the key's family is no other material either (`holz` beside MDF, not `Timbercrete`).
  const ofFamily = (w: string) => families.length > 0 && expandSynonyms(w).concepts.some((c) => isFamilyKey(c.key, families) && c.words.includes(w));
  // Nor is a whole word of the entry's own name (`colle UF` of KBOB's MDF, KBOB's `Grès` for sand-lime), unless a binder leads the name;
  // `Sandstein` inside Kalksandstein is another stone.
  const own = (w: string, i: number) => e.nameTokens.includes(w) && !(binder[i] && leads(i));
  // A stem names no form, so the name must, alone or ending a compound (`Natursteinplatte`); `Granite Naturstein plancher` is no worktop.
  // Not headedBy: its 4-letter heads would let `plan` or `bloc` end a compound.
  const formWords = forms.flatMap((f) => [...f]).filter((x) => x.length > 5);
  const formed = (w: string) => isForm(w) || formWords.some((x) => w.endsWith(x));
  if (byStem && !rest.some(([w]) => formed(w))) return true;
  // Anything but a known qualifier or the family's form may be another material, binder or look; minScore does not apply.
  return rest.some(([w, i]) => contradicts(forms, w) || keyed[partOf[i]] && !QUALIFIERS.has(w) && !isForm(w) && !own(w, i) && !ofFamily(w));
}
