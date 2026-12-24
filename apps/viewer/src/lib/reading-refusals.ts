/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read (#14911), with the catalogue it is written in. */

import { registerEnglish } from '@/i18n/registry';
import { readingRefusalsEn } from '@/i18n/catalogues/reading-refusals.en';
import { refusal, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(readingRefusalsEn);

export const readingRefusal = (key: keyof typeof readingRefusalsEn, params?: RefusalMessage['params']): Refusal => refusal(key, params);

/** One refusal, or several joined, to quote in a sentence. The list must not be empty. */
export const quotedReading = ([first, ...rest]: readonly Refusal[]): Refusal =>
  rest.length === 0 ? first : readingRefusal('readingRefusal.list', { first, rest: quotedReading(rest) });
