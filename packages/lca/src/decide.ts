/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When the lexical matcher's best entry is no answer: a unit beside a binder,
 * a decisive key beside another material, a stone-look product's leftovers.
 * Other matchers are never vetoed.
 */

import type { LcaMaterial } from './dataset.js';
import { cleaning, folded, normalized, qualifiedAlike, unreadable, withoutImitatedStone } from './clean.js';
import { expandSynonyms, headedBy, within } from './normalize.js';
import { keysNamed } from './score.js';
import { BINDER_HEADS, BINDER_STEMS, BINDER_WORDS, BINDERS, DECISIVE_KEYS, FAMILY, MASONRY_CODES, MASONRY_GROUP, NO_ENTRY_FAMILY, PHRASE_FAMILY, QUALIFIERS, SHORT_QUALIFIERS, WORKTOP_PHRASE, WORKTOP_WORD, entryForms, formsOf, otherForm } from './synonyms.js';
import { tokens } from './words.js';

/** Abbreviations that name no material (`z.B.`, `o.ä.`). */
const ABBREVIATED = /(?<![a-z])(?:z\W*b|u\W*a|d\W*h|i\W*a|o\W*ae)(?![a-z])/g;
/**
 * A single letter may be a spelled code (`P. U.`, `p.v.c.`, `H-P-L`). Some read plainly whatever stands beside them: a French
 * elision (`l'extérieur`), a unit after a number (`2 m`, `0.99 W/mK`) and a dimension `x` (`60 cm x 60`). Of the rest, two in a row
 * are a code (`Typ P U`, `p=u`, `60 P.U.`); one alone is known as `à`, German `u.`, a type (`Typ A`, `KS-L`), a symbol before `=`
 * (`d=30`) or a fire class (`B-s1, d0`).
 */
const LONE = /(?<![a-z0-9])[a-z](?![a-z0-9])/g;
const KNOWN_BEFORE = /(?:typ|type|variante|klasse|class|ks)\W*$/;
const KNOWN_AFTER = /^(?:\s*=|\W*s\d)/;
const LETTER_PAIR = /(?<![a-z0-9])[a-z][^a-z0-9]+[a-z](?![a-z0-9])/;
const plain = (text: string) => (l: string, at: number) => {
  const before = text.slice(0, at).trimEnd(), after = text.slice(at + 1);
  const elision = /[cdjlmnst]/.test(l) && /^['’][a-z]/.test(after);
  const dimension = l === 'x' && /(?:\d|mm|cm|m)$/.test(before) && /^\s*\d/.test(after);
  const unit = /[mltgwnkhsv]/.test(l) && /\d$/.test(before);
  return elision || dimension || unit;
};
const lonelyLetter = (flat: string) => {
  const text = flat.replace(ABBREVIATED, ' ');
  const isPlain = plain(text);
  const rest = [...text.matchAll(LONE)].filter(({ 0: l, index: at }) => !isPlain(l, at));
  // The plain letters out of the way, a pair left is a spelled code (`à l'extérieur` and `2 m x 3 m` are none).
  let others = text;
  for (const { index: at } of [...text.matchAll(LONE)].filter(({ 0: l, index: at }) => isPlain(l, at))) others = `${others.slice(0, at)}0${others.slice(at + 1)}`;
  return LETTER_PAIR.test(others) || rest.some(({ 0: l, index: at }) => {
    const before = text.slice(0, at).trimEnd(), after = text.slice(at + 1);
    return l !== 'a' && l !== 'u' && !KNOWN_BEFORE.test(before) && !KNOWN_AFTER.test(after);
  });
};
/**
 * The name the decision reads: every `:` part (`MDF Holz: mit PVC`, `PU-Kleber: MDF Holz`), not just the one ranking kept,
 * each its own clause so a negation ends with its part (`MDF Holz ohne Lack: mit PVC`).
 */
function decidedName(read: string): string {
  const { text, parts, kept } = cleaning(read);
  return kept < 0 ? text : parts.join(' ; ').replace(/\s+/g, ' ').trim();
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

/**
 * Whether the name leaves its best lexical entry `e` undecided. A unit entry
 * (KBOB's masonry, or what a unit, stone or MDF key names) beside a binder may
 * mean the mortar (`Kalksandstein Klebemörtel`, `Granite tiles adhesive`). A
 * decisive key decides only when every other word is a known qualifier
 * ({@link QUALIFIERS}): not `Sand lime brick Steinwolle`, `MDF Sand`. A stone-look product
 * (`Granit Optik Platte`, `Ceramic tiles granite`) is never decided.
 */
export function undecided(
  materialName: string,
  e: { material: LcaMaterial; nameTokens: readonly string[] },
): boolean {
  const read = normalized(materialName);
  // A letter no step can read may hide a key or another material (`МDF Holz PVC`, `Granite tiles + ᴘ.ᴠ.ᴄ.`).
  if (unreadable(read)) return true;
  const name = decidedName(read);
  // A stone-look product, ranked without its stone, is left to the user: its other words pick too much (`Platte` as OSB).
  if (withoutImitatedStone(name) !== name) return true;
  // `plan de travail` is a worktop only whole: not `Plan de façade`, `Travail du granit`.
  const words = tokens(name.replace(WORKTOP_PHRASE, WORKTOP_WORD));
  const concepts = expandSynonyms(name).concepts;
  const units = concepts.filter((c) => DECISIVE_KEYS.has(c.key));
  // A key with no entry (`granit`) reached the entry through its family; the same allowlist applies (`Mastic pour plan de travail en granit`).
  const stems = concepts.filter((c) => c.key in NO_ENTRY_FAMILY);
  const byStem = units.length === 0;
  const binder = words.map(isBinder);
  // Binders matter here for KBOB masonry reached without a decisive key (`Backstein Klebemörtel`); beside a key, QUALIFIERS rejects them anyway.
  // A binder the entry's own name does not qualify alike (`Panneau de fibres … colle UF`) beside a unit the keys or KBOB's masonry name.
  const masonry = e.material.code.startsWith(MASONRY_GROUP);
  const unit = masonry || units.some((c) => keysNamed([c], e.nameTokens) > 0);
  // A binder and the `free` after it say the units come without it (`mortar-free`).
  const without = new Set(words.flatMap((w, i) => (binder[i] && PRIVATIVE.has(words[i + 1]) ? [i, i + 1] : [])));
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
  // `plan de travail` split by marks is no worktop phrase (`plan;de;travail`), though the synonyms read it as one.
  if (/(?<!\p{L})plans?\s*[^\p{L}\p{N}\s-]\s*de(?!\p{L})|(?<!\p{L})de\s*[^\p{L}\p{N}\s-]\s*travail(?!\p{L})/iu.test(read)) return true;
  // The micro sign is a unit (`80 µm`).
  const flat = folded(name.replace(/μ/gu, 'u'));
  if (lonelyLetter(flat)) return true;
  // A two-letter word may be a material code (`PU`, `PE`), not only `mm` or `de`; a negation does not hide it (`ohne Mörtel PU`).
  const ownShort = (t: string) => entryNames.some((n) => new RegExp(`(?<![a-z])${t}(?![a-z])`).test(folded(n)));
  if (flat.split(/[^a-z]+/).some((t) => t.length === 2 && !SHORT_QUALIFIERS.has(t) && !(masonry && MASONRY_CODES.has(t)) && !ownShort(t))) return true;
  // The words the deciding keys do not name, each key word once (`Sand lime brick jointing sand` keeps a `sand`).
  const unitWords = deciding.flatMap((c) => c.words);
  const rest = words.flatMap((w, i) => {
    if (without.has(i)) return [];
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
  const forms = byStem ? entryForms(e.material.code, e.nameTokens) : deciding.map((c) => formsOf(c.key));
  const isForm = (w: string) => forms.some((f) => f.has(w));
  // A stem names no form, so the name must, alone or ending a compound (`Natursteinplatte`); `Granite Naturstein plancher` is no worktop.
  // Not headedBy: its 4-letter heads would let `plan` or `bloc` end a compound.
  const formWords = forms.flatMap((f) => [...f]).filter((x) => x.length > 5);
  const formed = (w: string) => isForm(w) || formWords.some((x) => w.endsWith(x));
  if (byStem && !rest.some(([w]) => formed(w))) return true;
  // Anything but a known qualifier or the family's form may be another material, binder or look; minScore does not apply.
  return rest.some(([w, i]) => otherForm(forms, w) || !QUALIFIERS.has(w) && !isForm(w) && !own(w, i) && !ofFamily(w));
}
