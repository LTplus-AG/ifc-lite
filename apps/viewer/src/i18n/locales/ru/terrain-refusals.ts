/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Russian refusal reasons for terrain cutting/replacement, zone emission, comparison and BCF review (#14777). */
export const terrainRefusalsRu = {
  'terrainRefusal.terrain.positionInvalid': 'Положение рельефа не является числом или слишком велико для выреза.',
  'terrainRefusal.terrain.pointInvalid': 'У точки рельефа значение не является числом или слишком велико для выреза.',
  'terrainRefusal.terrain.outlineInvalid': 'В контуре выреза есть координата, которая не является числом или слишком велика для выреза.',
  'terrainRefusal.terrain.triangleLimit': 'В рельефе слишком много треугольников для замены.',
  'terrainRefusal.terrain.inputLimit': 'Рельеф слишком подробный для этого выреза.',
  'terrainRefusal.terrain.outputLimit': 'Вырезанный рельеф превышает допустимый размер.',
  'terrainRefusal.terrain.unsupportedChannels': 'Замена рельефа не поддерживает объединённые или текстурированные каналы вершин.',
  'terrainRefusal.terrain.clipperLimit': 'Рельеф здесь слишком подробный для выреза.',
  'terrainRefusal.terrain.budgetRefused': 'Отказ в бюджете памяти для замены рельефа: {reason}',
  'terrainRefusal.terrain.aggregateLimit': 'Региональные рельефы вместе содержат слишком много треугольников для замены.',
  'terrainRefusal.terrain.retainedRefused': 'Отказ в размещении сохранённых буферов рельефа: {reason}',
  'terrainRefusal.terrain.budget.inFlightBytes': 'достигнут лимит данных контекста в обработке',
  'terrainRefusal.terrain.budget.decodedBytes': 'достигнут лимит рабочей памяти',
  'terrainRefusal.terrain.budget.gpuBytes': 'достигнут лимит видеопамяти',
  'terrainRefusal.terrain.budget.textureBytes': 'достигнут лимит памяти текстур',
  'terrainRefusal.terrain.budget.gpuTextureBytes': 'достигнут общий лимит видеопамяти и памяти текстур',
  'terrainRefusal.terrain.budget.entityIds': 'достигнут лимит идентификаторов элементов',
  'terrainRefusal.terrain.budget.reservations': 'слишком много активных резервирований контекста',
  'terrainRefusal.terrain.budget.staleGeneration': 'сцена изменилась до завершения этого обновления рельефа',
  'terrainRefusal.terrain.budget.disposed': 'сеанс контекста участка закрыт',
  'terrainRefusal.terrain.budget.released': 'резервирование памяти уже освобождено',
  'terrainRefusal.terrain.budget.alreadyAdopted': 'обновление рельефа уже применено',
  'terrainRefusal.zones.schemaTooOld': '{model} использует IFC2X3, в котором нет IfcSpatialZone.',
  'terrainRefusal.zones.rescaledByAlignment': '{model} была перенесена для выравнивания с другой моделью, поэтому её собственные координаты нельзя восстановить.',
  'terrainRefusal.zones.noMembers': 'Ни один элемент {model} не попадает в зоны этого набора.',
  'terrainRefusal.zones.noAnchor': 'В {model} нет этажа или контекста представления для привязки зон.',
  'terrainRefusal.zones.degenerateZone': 'У зоны в этом наборе нулевой размер, поэтому ничего не создано. Задайте реальный размер и повторите попытку.',
  'terrainRefusal.compare.alignmentUnavailable': 'Выравнивание модели недоступно для сравнения геометрии GPU.',
  'terrainRefusal.compare.modelsNotLoaded': 'Обе сравниваемые модели должны оставаться загруженными.',
  'terrainRefusal.bcf.stagedChanged': 'Подготовленная публикация BCF изменилась. Проверьте текущий вариант перед публикацией.',
  'terrainRefusal.bcf.outboxChanged': 'Постоянная очередь публикаций изменилась. Подготовьте и проверьте вариант заново.',
} as const;
