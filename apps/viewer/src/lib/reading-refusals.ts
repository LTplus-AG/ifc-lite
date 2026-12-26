/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read (#14911), with the catalogue it is written in. */

import { registerEnglish } from '@/i18n/registry';
import { readingRefusalsEn } from '@/i18n/catalogues/reading-refusals.en';
import { refusal, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(readingRefusalsEn);

export const readingRefusal = (key: keyof typeof readingRefusalsEn, params?: RefusalMessage['params']): Refusal => refusal(key, params);

/** A sentence quotes this many reasons; the rest it counts. */
const MAX_QUOTED = 20;

/** One refusal, or several joined, to quote in a sentence. The list must not be empty. Its English names all of them. */
export function quotedReading(refusals: readonly Refusal[]): Refusal {
  if (refusals.length === 1) return refusals[0];
  // One reason more is quoted rather than counted.
  const quoted = refusals.length > MAX_QUOTED + 1 ? refusals.slice(0, MAX_QUOTED) : [...refusals];
  if (quoted.length < refusals.length) quoted.push(readingRefusal('readingRefusal.more', { count: refusals.length - quoted.length }));
  const { message } = quoted.reduceRight((rest, first) => readingRefusal('readingRefusal.list', { first, rest }));
  return { reason: refusals.map(({ reason }) => reason).join('; '), message };
}
