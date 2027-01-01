/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { siteRoadsEn } from './catalogues/site-roads.en';

/** Startup validation metadata for the lazy catalogue for terrain roads and trees, checked against it in tests. */
export const siteRoadsShape = {
  'siteContext.trees.title': [],
  'siteContext.trees.symbols': ['count'],
  'siteContext.trees.assumed': ['count'],
  'siteContext.trees.offGround': ['count'],
  'siteContext.trees.gaps': ['count'],
  'siteContext.trees.excluded': ['count'],
  'siteContext.trees.limited': ['count'],
  'siteContext.trees.none': [],
  'siteContext.trees.failed': [],
  'siteContext.roads.title': [],
  'siteContext.roads.limit': ['radius'],
  'siteContext.roads.gaps': ['length'],
  'siteContext.roads.offGround': ['count'],
  'siteContext.roads.unstated': ['count'],
  'siteContext.roads.none': [],
  'siteContext.roads.failed': [],
} as const satisfies Record<keyof typeof siteRoadsEn, readonly string[]>;
