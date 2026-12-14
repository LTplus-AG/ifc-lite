/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The words of an authored name outside its negations, as matching reads them. */

import { folded, KEYWORDS, scope } from './clean.js';

/**
 * Words that name no material (`ab Werk`, articles, units): matching on them
 * would pair unrelated entries. The two-letter ones only matter to the short
 * negated word check in `read`, since tokens are 3+ letters.
 */
export const GENERIC = new Set([
  'la', 'le', 'de', 'du', 'un', 'en', 'au', 'il', 'lo', 'di', 'da', 'an', 'of', 'im', 'am', 'zu', 'cm', 'mm', 'dm',
  'gli', 'una', 'uno', 'del', 'dei', 'della', 'dello', 'degli',
  'material', 'materials', 'materiau', 'materiaux', 'werk', 'und', 'mit', 'fuer', 'pour', 'avec',
  'the', 'any', 'les', 'une', 'des', 'der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'einen', 'aucun', 'aucune', 'jede', 'jeder', 'jedes',
]);

/** `ni` opens a negation only as `ni X ni Y`. Without `sans` it may still be nickel, so the negation reader only calls it unclear. */
const FRENCH = String.raw`sans|ni(?![a-z])(?=${scope(true)}?(?<![a-z])ni(?![a-z]))`;
export const NEGATION = new RegExp(String.raw`(?<![a-z0-9])(?:(?:${KEYWORDS})(?![a-z])${scope(false)}|(?:${FRENCH})(?![a-z])${scope(true)})`, 'gs');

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

/**
 * Folded word tokens of 3+ characters, negated and generic words dropped.
 * Digits split words, so `EPS200` reads as `EPS 200` and grades such as
 * `C50` leave no token to hit unrelated entries like `NovoCon C50/E25`.
 */
const isToken = (t: string): boolean => t.length >= 3 && !GENERIC.has(t);

export function tokens(text: string): string[] {
  return affirmed(text).split(/[^a-z]+/).filter(isToken);
}

/** Words one space apart; digits separate words too, so `Stahl235` reads `stahl`. */
export function spaced(text: string): string {
  return text.replace(/[^a-z]+/g, ' ').trim();
}
