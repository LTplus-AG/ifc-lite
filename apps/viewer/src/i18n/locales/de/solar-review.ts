/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../../types';

export const solarReviewDe = {
  'solarAnalysis.reviewTitle': "Umgebung prüfen",
  'solarAnalysis.reviewMap': "Nach Norden ausgerichtete Karte mit Geländehöhen, umliegenden Gebäuden und IFC-Dächern",
  'solarAnalysis.reviewNorth': "N",
  'solarAnalysis.reviewEast': "O",
  'solarAnalysis.reviewSouth': "S",
  'solarAnalysis.reviewWest': "W",
  'solarAnalysis.reviewTerrain': "Geländehöhe (niedrig bis hoch)",
  'solarAnalysis.reviewBuildings': "Umliegende Gebäude",
  'solarAnalysis.reviewRoofs': "IFC-Dächer",
  'solarAnalysis.reviewHorizon': "Entfernter Geländehorizont",
  'solarAnalysis.reviewObserver': "Beobachtungshöhe über dem Standortgelände: {height} m",
  'solarAnalysis.reviewEstimated': "Geschätzte Höhe",
  'solarAnalysis.reviewDuplicate': "IFC-Duplikat",
  'solarAnalysis.reviewExcludeBuilding': "{name} ausschließen",
  'solarAnalysis.reviewExclude': "Ausschließen",
  'solarAnalysis.reviewBuildingHeight': "Höhe von {name} (m)",
  'solarAnalysis.reviewApplyHeight': "Höhe für {name} übernehmen",
  'solarAnalysis.reviewResetHeight': "Höhe für {name} zurücksetzen",
  'solarAnalysis.reviewReset': "Zurücksetzen",
  'solarAnalysis.reviewCounts': "{estimated} geschätzte Höhen · {duplicates} IFC-Duplikate · {excluded} ausgeschlossen",
  'solarAnalysis.reviewSearch': "Gebäude suchen",
  'solarAnalysis.reviewNoBuildings': "Keine passenden Gebäude",
} as const satisfies Record<string, TranslationValue>;
