/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { storageRefusalsEn } from './catalogues/storage-refusals.en';

type Key = keyof typeof storageRefusalsEn extends `storageRefusal.${infer Tail}` ? Tail : never;

/** Startup validation metadata for the lazy storage refusals; checked against the catalogue in tests. */
const shape = {
  'noWebGpu': [],
  'fileChanged': [],
  'incompleteTile': ['failed', 'missing', 'references', 'tile'],
  'tileRefused': ['tile'],
  'scriptsUnreadable': [],
  'scriptsUnsupported': [],
  'scriptsDiffer': [],
  'scriptsUnsaved': [],
  'scriptsChanged': [],
  'scriptsLibraryFull': [],
} as const satisfies Record<Key, readonly string[]>;

export function storageRefusalMessageParameters(tail: string): readonly string[] | null {
  return Object.hasOwn(shape, tail) ? shape[tail as Key] : null;
}
