/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

export const siteLayersEn = {
  'siteContext.workspace.close': 'Close Site panel',
  'siteContext.worldwide.confirmHeight': 'Declare {crs}',
  'siteContext.worldwide.confirmHeightHint': 'Only if the model\'s heights already use this reference. Nothing is converted.',
  'siteContext.worldwide.sourceHeightsEmptyHint': 'No 3D buildings were loaded because source heights are missing here. Choose Estimated 3D or Flat 2D to load footprints explicitly.',
  'siteContext.worldwide.sourceHeightsKeptPreviousHint': 'Previous buildings remain loaded because source heights are missing here. Choose Estimated 3D or Flat 2D to replace them explicitly.',
  'siteContext.worldwide.tryEstimated3d': 'Load Estimated 3D',
  'siteContext.worldwide.tryFlat2d': 'Load Flat 2D',
  'siteContext.worldwide.hideContextBuilding': 'Hide context building',
  'siteContext.worldwide.hideContextBuildingHint': 'Select an overlapping context building in 3D, then choose Hide context building in Properties.',
  'siteContext.worldwide.restoreContextBuildings': 'Restore hidden context buildings ({count})',
  'siteContext.coverage.title': 'Regional coverage',
  'siteContext.coverage.intro': 'Regions with detailed data of their own. A model needs the height reference shown to use it; everywhere else the worldwide layers apply.',
  'siteContext.coverage.region.switzerland': 'Switzerland',
  'siteContext.coverage.region.amsterdam': 'Amsterdam (Netherlands)',
  'siteContext.coverage.region.london': 'London (England)',
  'siteContext.coverage.region.paris': 'Paris (Mainland France)',
  'siteContext.coverage.region.berlin': 'Berlin (Germany)',
  'siteContext.coverage.region.helsinki': 'Helsinki (Finland)',
  'siteContext.coverage.region.global': 'Global (worldwide)',
} as const satisfies Record<string, TranslationValue>;
