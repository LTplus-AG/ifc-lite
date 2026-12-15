/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When the lexical matcher's best entry is no answer: a unit beside a binder,
 * a decisive key beside another material, a stone-look product's leftovers.
 * Other matchers are never vetoed.
 */

import type { LcaMaterial } from './dataset.js';
import { cleanMaterialName, folded, qualifiedAlike, withoutImitatedStone } from './clean.js';
import { expandSynonyms, headedBy, within } from './normalize.js';
import { keysNamed } from './score.js';
import { BINDER_HEADS, BINDER_STEMS, BINDER_WORDS, BINDERS, DECISIVE_KEYS, FAMILY, MASONRY_GROUP, PHRASE_FAMILY, QUALIFIERS, SHORT_QUALIFIERS, formsOf } from './synonyms.js';
import { affirmed, tokens } from './words.js';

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
  const name = cleanMaterialName(materialName);
  // A stone-look product, ranked without its stone, is left to the user: its other words pick too much (`Platte` as OSB).
  if (withoutImitatedStone(name) !== name) return true;
  const words = tokens(name);
  const units = expandSynonyms(name).concepts.filter((c) => DECISIVE_KEYS.has(c.key));
  // Binders matter here for KBOB masonry reached without a decisive key (`Backstein Klebemörtel`); beside a key, QUALIFIERS rejects them anyway.
  // A binder the entry's own name does not qualify alike (`Panneau de fibres … colle UF`) beside a unit the keys or KBOB's masonry name.
  const unit = e.material.code.startsWith(MASONRY_GROUP) || units.some((c) => keysNamed([c], e.nameTokens) > 0);
  // A binder and the `free` after it say the units come without it (`mortar-free`).
  const without = new Set(words.flatMap((w, i) => (isBinder(w) && PRIVATIVE.has(words[i + 1]) ? [i, i + 1] : [])));
  const entryNames = [e.material.name.de, e.material.name.fr];
  const bound = (w: string, i: number) => isBinder(w) && !without.has(i) && !qualifiedAlike(name, w, entryNames);
  if (unit && words.some(bound)) return true;
  if (units.length === 0) return false;
  // Only the keys that name this entry decide it; another decisive key is another product (`MDF Granitplatte`).
  const deciding = units.filter((c) => keysNamed([c], e.nameTokens) > 0);
  if (deciding.length === 0) return true;
  // A two-letter word may be a material code (`PU`, `PE`), not only `mm` or `de`.
  const ownShort = (t: string) => entryNames.some((n) => new RegExp(`(?<![a-z])${t}(?![a-z])`).test(folded(n)));
  if (affirmed(name).split(/[^a-z]+/).some((t) => t.length === 2 && !SHORT_QUALIFIERS.has(t) && !ownShort(t))) return true;
  // The words the deciding keys do not name, each key word once (`Sand lime brick jointing sand` keeps a `sand`).
  const unitWords = deciding.flatMap((c) => c.words);
  const rest = words.filter((w, i) => {
    if (without.has(i)) return false;
    const at = unitWords.indexOf(w);
    if (at >= 0) unitWords.splice(at, 1);
    return at < 0;
  });
  const families = deciding.map((c) => PHRASE_FAMILY[c.key]).filter((f) => f !== undefined);
  // A word of the key's family is no other material either (`holz` beside MDF).
  const ofFamily = (w: string) => families.length > 0 && expandSynonyms(w).concepts.some((c) => isFamilyKey(c.key, families));
  // Nor is a whole word of the entry's own name (`colle UF` of KBOB's MDF, KBOB's `Grès` for sand-lime); `Sandstein` inside Kalksandstein is another stone.
  const own = (w: string) => e.nameTokens.includes(w);
  const forms = deciding.map((c) => formsOf(c.key));
  // Anything but a known qualifier or the family's form may be another material, binder or look; minScore does not apply.
  return rest.some((w) => !ofFamily(w) && !own(w) && !QUALIFIERS.has(w) && !forms.some((f) => f.has(w)));
}
