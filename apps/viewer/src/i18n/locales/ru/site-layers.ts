/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const siteLayersRu = {
  "siteContext.workspace.close": "Закрыть панель Участок",
  "siteContext.worldwide.confirmHeight": "Указать {crs}",
  "siteContext.worldwide.confirmHeightHint": "Только если высоты модели уже заданы в этой системе. Пересчёт не выполняется.",
  "siteContext.worldwide.sourceHeightsEmptyHint": "3D-здания не загружены, так как здесь отсутствуют исходные высоты. Выберите «Оценочное 3D» или «Плоское 2D» для явной загрузки контуров.",
  "siteContext.worldwide.sourceHeightsKeptPreviousHint": "Предыдущие здания сохранены, так как здесь отсутствуют исходные высоты. Выберите «Оценочное 3D» или «Плоское 2D», чтобы явно заменить их.",
  "siteContext.worldwide.tryEstimated3d": "Загрузить оценочное 3D",
  "siteContext.worldwide.tryFlat2d": "Загрузить плоское 2D",
  "siteContext.worldwide.hideContextBuilding": "Скрыть здание окружения",
  "siteContext.worldwide.hideContextBuildingHint": "Выберите в 3D здание окружения, пересекающееся с проектом, и скройте его в панели свойств.",
  "siteContext.worldwide.restoreContextBuildings": "Показать скрытые здания окружения ({count})",
  "siteContext.coverage.title": "Региональное покрытие",
  "siteContext.coverage.intro": "Регионы с собственными подробными данными. Чтобы их использовать, у модели должна быть указанная система высот; в остальных местах действуют всемирные слои.",
  "siteContext.coverage.region.switzerland": "Швейцария",
  "siteContext.coverage.region.amsterdam": "Амстердам (Нидерланды)",
  "siteContext.coverage.region.london": "Лондон (Англия)",
  "siteContext.coverage.region.paris": "Париж (континентальная Франция)",
  "siteContext.coverage.region.berlin": "Берлин (Германия)",
  "siteContext.coverage.region.helsinki": "Хельсинки (Финляндия)",
  "siteContext.coverage.region.global": "Весь мир",
} as const;
