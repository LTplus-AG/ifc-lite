/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/** The Site panel's note on the roads drawn on the terrain. A lazy catalogue: it registers with that note (`lazy-catalogues.ts`). */
export const siteRoadsEn = {
  'siteContext.roads.title': 'Roads on the terrain',
  'siteContext.roads.limit': 'The drawing limit is reached: only roads within {radius} m of the site are drawn.',
  'siteContext.roads.gaps': 'About {length} m of road lines are not drawn, because the terrain has a gap there or ends before them.',
  'siteContext.roads.offGround': 'Bridges and tunnel sections, in the 2D plan only: {count}',
  'siteContext.roads.unstated': 'Not drawn, because the source does not say whether the road lies on the ground: {count}',
  'siteContext.roads.none': 'No roads are drawn on the terrain.',
  'siteContext.roads.failed': 'The roads could not be laid on the terrain.',
} as const satisfies Record<string, TranslationValue>;
