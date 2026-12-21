/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../../types';

export const solarReviewFr = {
  'solarAnalysis.reviewTitle': "Vérifier les environs",
  'solarAnalysis.reviewMap': "Carte orientée au nord avec les altitudes du terrain, les bâtiments voisins et les toitures IFC",
  'solarAnalysis.reviewNorth': "N",
  'solarAnalysis.reviewEast': "E",
  'solarAnalysis.reviewSouth': "S",
  'solarAnalysis.reviewWest': "O",
  'solarAnalysis.reviewTerrain': "Altitude du terrain (basse à haute)",
  'solarAnalysis.reviewBuildings': "Bâtiments voisins",
  'solarAnalysis.reviewRoofs': "Toitures IFC",
  'solarAnalysis.reviewHorizon': "Horizon du terrain lointain",
  'solarAnalysis.reviewObserver': "Hauteur d’observation au-dessus du sol du site : {height} m",
  'solarAnalysis.reviewEstimated': "Hauteur estimée",
  'solarAnalysis.reviewDuplicate': "Doublon IFC",
  'solarAnalysis.reviewExcludeBuilding': "Exclure {name}",
  'solarAnalysis.reviewExclude': "Exclure",
  'solarAnalysis.reviewBuildingHeight': "Hauteur de {name} (m)",
  'solarAnalysis.reviewApplyHeight': "Appliquer la hauteur de {name}",
  'solarAnalysis.reviewResetHeight': "Réinitialiser la hauteur de {name}",
  'solarAnalysis.reviewReset': "Réinitialiser",
  'solarAnalysis.reviewCounts': "{estimated} hauteurs estimées · {duplicates} doublons IFC · Exclusions : {excluded}",
  'solarAnalysis.reviewSearch': "Rechercher des bâtiments",
  'solarAnalysis.reviewNoBuildings': "Aucun bâtiment correspondant",
} as const satisfies Record<string, TranslationValue>;
