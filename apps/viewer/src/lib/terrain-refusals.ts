/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy refusal catalogue for terrain cutting/replacement, zone emission,
 * comparison and BCF publication review (#14777). Must never be imported at startup.
 */

import { registerEnglish } from '@/i18n/registry';
import { terrainRefusalsEn } from '@/i18n/catalogues/terrain-refusals.en';
import { refusal, RefusalError, type Refusal, type RefusalMessage } from './refusal';

registerEnglish(terrainRefusalsEn);

type Tail = keyof typeof terrainRefusalsEn extends `terrainRefusal.${infer Key}` ? Key : never;

export const terrainRefusal = (key: Tail, params?: RefusalMessage['params']): Refusal =>
  refusal(`terrainRefusal.${key}`, params);

/** A RefusalError whose `.name` stays `'Error'` for callers/tests matching `^Error: ...`. */
export function terrainRefusalError(key: Tail, params?: RefusalMessage['params']): RefusalError {
  const error = new RefusalError(terrainRefusal(key, params));
  error.name = 'Error';
  return error;
}

const CLIPPER_BUDGET_RE = /invalid terrain clipping geometry|terrain (?:clipping (?:work|output|JSON)|intermediate) budget exceeded/i;

/** Map raw Rust `terrain_clip.rs` budget/geometry errors to a localized user refusal. */
export function clipTerrainRefusalError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (CLIPPER_BUDGET_RE.test(message)) {
    console.warn('[site-context] terrain clipper refused:', error);
    return terrainRefusalError('terrain.clipperLimit');
  }
  return error;
}
