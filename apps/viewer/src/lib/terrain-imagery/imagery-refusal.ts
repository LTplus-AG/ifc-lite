/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy translation helper for aerial and map-layer terrain imagery refusals (#14522).
 * Kept separate from `terrain-refusals.ts` so pure imagery modules do not pull in
 * mutation/refusal helpers, and never imported at viewer startup.
 */

import { registerEnglish, resolve } from '@/i18n/registry';
import type { TranslationParameters } from '@/i18n/types';
import { terrainRefusalsEn } from '@/i18n/catalogues/terrain-refusals.en';

registerEnglish(terrainRefusalsEn);

type ImageryRefusalKey = keyof typeof terrainRefusalsEn extends `terrainRefusal.${infer Key}`
  ? (Key extends `imagery.${string}` ? Key : never)
  : never;

/** Resolve an imagery refusal message from the lazy terrain-refusals catalogue in the active locale. */
export const translateImageryRefusal = (key: ImageryRefusalKey, params?: TranslationParameters): string =>
  resolve(`terrainRefusal.${key}`, params);
