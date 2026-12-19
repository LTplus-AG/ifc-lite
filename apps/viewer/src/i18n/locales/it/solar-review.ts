/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../../types';

export const solarReviewIt = {
  'solarAnalysis.reviewTitle': "Verifica il contesto",
  'solarAnalysis.reviewMap': "Mappa orientata a nord con quote del terreno, edifici circostanti e coperture IFC",
  'solarAnalysis.reviewNorth': "N",
  'solarAnalysis.reviewEast': "E",
  'solarAnalysis.reviewSouth': "S",
  'solarAnalysis.reviewWest': "O",
  'solarAnalysis.reviewTerrain': "Quota del terreno (da bassa ad alta)",
  'solarAnalysis.reviewBuildings': "Edifici circostanti",
  'solarAnalysis.reviewRoofs': "Coperture IFC",
  'solarAnalysis.reviewHorizon': "Orizzonte del terreno distante",
  'solarAnalysis.reviewObserver': "Altezza di osservazione sopra il suolo del sito: {height} m",
  'solarAnalysis.reviewEstimated': "Altezza stimata",
  'solarAnalysis.reviewDuplicate': "Duplicato IFC",
  'solarAnalysis.reviewExcludeBuilding': "Escludi {name}",
  'solarAnalysis.reviewExclude': "Escludi",
  'solarAnalysis.reviewBuildingHeight': "Altezza di {name} (m)",
  'solarAnalysis.reviewApplyHeight': "Applica l’altezza di {name}",
  'solarAnalysis.reviewResetHeight': "Ripristina l’altezza di {name}",
  'solarAnalysis.reviewReset': "Ripristina",
  'solarAnalysis.reviewCounts': "{estimated} altezze stimate · {duplicates} duplicati IFC · Esclusioni: {excluded}",
  'solarAnalysis.reviewSearch': "Cerca edifici",
  'solarAnalysis.reviewNoBuildings': "Nessun edificio corrispondente",
} as const satisfies Record<string, TranslationValue>;
