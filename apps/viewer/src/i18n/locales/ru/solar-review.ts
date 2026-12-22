/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationValue } from '../../types';

export const solarReviewRu = {
  'solarAnalysis.reviewTitle': "Проверка окружения",
  'solarAnalysis.reviewMap': "Карта с севером вверху: высоты рельефа, окружающие здания и крыши IFC",
  'solarAnalysis.reviewNorth': "С",
  'solarAnalysis.reviewEast': "В",
  'solarAnalysis.reviewSouth': "Ю",
  'solarAnalysis.reviewWest': "З",
  'solarAnalysis.reviewTerrain': "Высота рельефа (от низкой к высокой)",
  'solarAnalysis.reviewBuildings': "Окружающие здания",
  'solarAnalysis.reviewRoofs': "Крыши IFC",
  'solarAnalysis.reviewHorizon': "Горизонт дальнего рельефа",
  'solarAnalysis.reviewObserver': "Высота наблюдения над уровнем земли на участке: {height} м",
  'solarAnalysis.reviewEstimated': "Расчётная высота",
  'solarAnalysis.reviewDuplicate': "Дубликат IFC",
  'solarAnalysis.reviewExcludeBuilding': "Исключить {name}",
  'solarAnalysis.reviewExclude': "Исключить",
  'solarAnalysis.reviewBuildingHeight': "Высота здания {name} (м)",
  'solarAnalysis.reviewApplyHeight': "Применить высоту для {name}",
  'solarAnalysis.reviewResetHeight': "Сбросить высоту для {name}",
  'solarAnalysis.reviewReset': "Сбросить",
  'solarAnalysis.reviewCounts': "Расчётные высоты: {estimated} · Дубликаты IFC: {duplicates} · Исключено: {excluded}",
  'solarAnalysis.reviewSearch': "Поиск зданий",
  'solarAnalysis.reviewNoBuildings': "Подходящих зданий нет",
} as const satisfies Record<string, TranslationValue>;
