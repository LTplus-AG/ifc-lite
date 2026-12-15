/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When the lexical matcher's best entry is no answer: a unit beside a binder,
 * a decisive key beside another material, a stone-look product's leftovers.
 * Other matchers are never vetoed.
 */

import type { LcaMaterial } from './dataset.js';
import { cleanMaterialName, qualifiedAlike, withoutImitatedStone } from './clean.js';
import type { MatchCandidate } from './match.js';
import { expandSynonyms, headedBy, within } from './normalize.js';
import { keysNamed } from './score.js';
import { BINDER_STEMS, BINDER_WORDS, BINDERS, DECISIVE_KEYS, FAMILY, MASONRY_GROUP, OTHER_MATERIALS, PHRASE_FAMILY } from './synonyms.js';
import { tokens } from './words.js';

/** A binder word or a compound it heads (`klebemoertel`, `moertelbett`), not `mortarboard`, `rendering` or `moertelfrei`. */
export const isBinder = (t: string) => BINDER_WORDS.includes(t) || BINDERS.some((b) => headedBy(t, b)) || BINDER_STEMS.some((b) => within(t, b) && !/(?:frei|los)(?:e|en|er|es|em)?$/.test(t));

/** Whether a key is a family's generic word (`wood`, `holz`), not a product that shares it (`plywood`). */
export const isFamilyKey = (key: string, families: readonly string[]) => families.some((f) => key === f || FAMILY[key] === f);

/**
 * Whether the name leaves its best lexical entry `e` undecided. A unit entry
 * (KBOB's masonry, or what a unit, stone or MDF key names) beside a binder may
 * mean the mortar (`Kalksandstein Klebemörtel`, `Granite tiles adhesive`). A
 * decisive key decides only when the rest of the name names no other material
 * (not `Sand lime brick Steinwolle`, `MDF Sand`). A stone-look product
 * (`Granit Optik Platte`, `Ceramic tiles granite`) is never decided. `named` is
 * the entry one word names on its own.
 */
export function undecided(
  materialName: string,
  e: { material: LcaMaterial; nameTokens: readonly string[] },
  named: (word: string) => MatchCandidate | undefined,
): boolean {
  const name = cleanMaterialName(materialName);
  // A stone-look product, ranked without its stone, is left to the user: its other words pick too much (`Platte` as OSB).
  if (withoutImitatedStone(name) !== name) return true;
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
  // `named` already holds a synonym's confidence; minScore does not apply, so a strict caller keeps the veto.
  return other.some((w) => {
    const n = named(w);
    return (n !== undefined && n.code !== e.material.code) || OTHER_MATERIALS.some((m) => within(w, m));
  });
}
