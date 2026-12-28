/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a wall takes no opening somewhere (#15251), in the user's language. */

import { SECTION_REFUSAL } from '../../../../packages/create/src/in-store/wall-section.js';
import type { TranslationKey } from '@/i18n';
import { refusalFrom, type Refusal } from '@/lib/refusal';

export const SECTION_REASON = {
  empty: 'hostedPlace.wallGap', detached: 'hostedPlace.detachedFill',
  uneven: 'hostedPlace.unevenWall', split: 'hostedPlace.splitWall', shallow: 'hostedPlace.shallowCut',
} as const satisfies Readonly<Record<keyof typeof SECTION_REFUSAL, TranslationKey>>;

/** The refusal behind an error of the hosted builders; the builders themselves only speak English. */
export function hostedRefusalFrom(error: unknown): Refusal {
  const refusal = refusalFrom(error);
  for (const section of ['uneven', 'split', 'shallow', 'empty', 'detached'] as const) {
    if (refusal.reason === SECTION_REFUSAL[section]) return { ...refusal, message: { labelKey: SECTION_REASON[section] } };
  }
  return refusal;
}
