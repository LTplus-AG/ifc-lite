/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

/** The Site panel's notes on roads and trees drawn on the terrain. A lazy catalogue: it registers with that note (`lazy-catalogues.ts`). */
export const siteRoadsEn = {
  'siteContext.trees.title': 'Mapped trees on terrain',
  'siteContext.trees.symbols': 'Mapped positions ({count}). All tree heights and crown sizes are symbolic.',
  'siteContext.trees.assumed': 'Ground level assumed where the source gives no level ({count}).',
  'siteContext.trees.offGround': 'Off-ground records left in the plan ({count}).',
  'siteContext.trees.gaps': 'Points with missing or conflicting terrain heights ({count}).',
  'siteContext.trees.excluded': 'Duplicate, invalid or out-of-bounds records omitted ({count}).',
  'siteContext.trees.limited': 'Drawing limit reached. Omitted records ({count}).',
  'siteContext.trees.none': 'No usable tree points in the site plan. Tree coverage may be missing.',
  'siteContext.trees.failed': 'The mapped trees could not be placed on the terrain.',
  'siteContext.roads.title': 'Roads on the terrain',
  'siteContext.roads.limit': 'The drawing limit is reached: only roads within {radius} m of the site are drawn.',
  'siteContext.roads.gaps': 'About {length} m of road lines are not drawn, because the terrain has a gap there or ends before them.',
  'siteContext.roads.offGround': 'Bridges and tunnel sections, in the 2D plan only: {count}',
  'siteContext.roads.unstated': 'Not drawn, because the source does not say whether the road lies on the ground: {count}',
  'siteContext.roads.none': 'No roads are drawn on the terrain.',
  'siteContext.roads.failed': 'The roads could not be laid on the terrain.',
} as const satisfies Record<string, TranslationValue>;
