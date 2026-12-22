/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../types';

export const solarReviewEn = {
  'solarAnalysis.reviewTitle': "Review surroundings",
  'solarAnalysis.reviewMap': "North-up map of terrain elevation, surrounding buildings and IFC roofs",
  'solarAnalysis.reviewNorth': "N",
  'solarAnalysis.reviewEast': "E",
  'solarAnalysis.reviewSouth': "S",
  'solarAnalysis.reviewWest': "W",
  'solarAnalysis.reviewTerrain': "Terrain elevation (low to high)",
  'solarAnalysis.reviewBuildings': "Surrounding buildings",
  'solarAnalysis.reviewRoofs': "IFC roofs",
  'solarAnalysis.reviewHorizon': "Distant terrain horizon",
  'solarAnalysis.reviewObserver': "Observer height above site ground: {height} m",
  'solarAnalysis.reviewEstimated': "Estimated height",
  'solarAnalysis.reviewDuplicate': "IFC duplicate",
  'solarAnalysis.reviewExcludeBuilding': "Exclude {name}",
  'solarAnalysis.reviewExclude': "Exclude",
  'solarAnalysis.reviewBuildingHeight': "Height of {name} (m)",
  'solarAnalysis.reviewApplyHeight': "Apply height for {name}",
  'solarAnalysis.reviewResetHeight': "Reset height for {name}",
  'solarAnalysis.reviewReset': "Reset",
  'solarAnalysis.reviewCounts': "{estimated} estimated heights · {duplicates} IFC duplicates · {excluded} excluded",
  'solarAnalysis.reviewSearch': "Search buildings",
  'solarAnalysis.reviewNoBuildings': "No matching buildings",
} as const satisfies Record<string, TranslationValue>;
