/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { siteRoadsEn } from './catalogues/site-roads.en';

/** Startup validation metadata for the lazy catalogue of the roads on the terrain; checked against it in tests. */
export const siteRoadsShape = {
  'siteContext.roads.title': [],
  'siteContext.roads.limit': ['radius'],
  'siteContext.roads.gaps': ['length'],
  'siteContext.roads.offGround': ['count'],
  'siteContext.roads.unstated': ['count'],
  'siteContext.roads.none': [],
  'siteContext.roads.failed': [],
} as const satisfies Record<keyof typeof siteRoadsEn, readonly string[]>;
