/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Russian texts of the exporter's warnings (#14777). */
export const exportWarningsRu = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.andAlso': '{line} {next}',
  'exportWarning.editsLeftOut': 'Изменения геопривязки не записаны. {reason}',
  'exportWarning.notExported': 'Геопривязка не экспортирована: {reason}',
  'exportWarning.sessionLeftOut': 'Изменения геопривязки из этого сеанса не записаны. При экспорте используется геопривязка файла или локальные координаты.',
  'exportWarning.sessionLeftOutWhy': 'Изменения геопривязки из этого сеанса не записаны. При экспорте используется геопривязка файла или локальные координаты. {reason}',
  'exportWarning.georefNoContext': 'Не удалось создать IfcMapConversion: нет IfcGeometricRepresentationContext для SourceCRS. IfcProjectedCRS это не затрагивает.',
  'exportWarning.georefNoCrs': 'Не удалось создать IfcMapConversion: для TargetCRS не указан IfcProjectedCRS, и в файле его нет. Ничего не записано.',
  'exportWarning.georefPartialPosition': 'Не удалось создать IfcMapConversion по неполным данным: нужны Eastings, Northings и OrthogonalHeight.',
  'exportWarning.georefDifferentTarget': 'IfcMapConversion ссылается на другую систему координат, например IfcGeographicCRS. При экспорте её нельзя изменить или заменить. Изменения не записаны.',
  'exportWarning.georefAmbiguousTarget': 'У IfcMapConversion нет действительной ссылки на целевую систему координат. В файле несколько записей IfcProjectedCRS. Укажите нужную запись в TargetCRS и повторите попытку.',
  'exportWarning.georefPositionalTarget': 'После изменения по позиции у TargetCRS нет действительной ссылки. Это изменение перезапишет новую ссылку. Отмените изменение или укажите в TargetCRS запись IfcProjectedCRS.',
  'exportWarning.georefNoPosition': 'Для нового IfcProjectedCRS не указано положение.',
  'exportWarning.georefIfc2x3': 'Создавать и изменять геопривязку можно только в IFC4 и новее. IFC2X3 не поддерживает IfcProjectedCRS и IfcMapConversion.',
  'exportWarning.georefPartialFactors': 'Не удалось записать IfcMapConversionScaled: нужны все три значения FactorX, FactorY и FactorZ, и они должны быть конечными числами. Коэффициенты не записаны.',
  'exportWarning.georefFactorsOnUnscaled': 'Не удалось записать FactorX, FactorY и FactorZ в существующий IfcMapConversion: они есть только у IfcMapConversionScaled, а это изменение не меняет класс. Коэффициенты не записаны.',
  'exportWarning.georefScaledUndeclared': 'Не удалось записать IfcMapConversionScaled в файл с FILE_SCHEMA {schema}: этот класс есть только в IFC4X3 и IFC4X3_ADD2. IfcMapConversion записан без FactorX, FactorY и FactorZ.',
  'exportWarning.georefMapUnit': 'Единицу карты «{unit}» нельзя записать как IfcNamedUnit: поддерживаются только метры (с любой приставкой СИ), FOOT и US SURVEY FOOT. Поле IfcProjectedCRS.MapUnit оставлено пустым, чтобы не указывать метры ошибочно.',
  'exportWarning.mapUnitsTargetNotCrs': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: цель не является IfcProjectedCRS экспортируемого файла. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mapUnitsUnreadableOperation': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: операцию с координатами из файла нельзя надёжно прочитать. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mapUnitsWkt': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: определение WKT в файле может задавать собственные единицы координат. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mapUnitsUnknownUnit': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: нужная единица длины отсутствует, неоднозначна или не поддерживается. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mapUnitsOtherOperation': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: операция с координатами из файла не является IfcMapConversion. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mapUnitsInvalidOperation': 'Не удалось перевести в метры единицы карты IfcProjectedCRS #{id}: у операции с координатами недопустимые смещения или масштаб. Единицы карты и операции с координатами не изменены.',
  'exportWarning.mergeUncoveredSchema': 'Модель «{model}» ({schema}) переведена в общую единицу длины по атрибутам длины IFC4. Длины в классах, которые есть только в {schema} (например, длины и радиусы сегментов трассы), могли остаться без пересчёта. Проверьте геометрию инфраструктуры.',
  'exportWarning.mergeGeorefKept': 'Модель «{model}» имеет геопривязку. При переводе в общую единицу длины смещения остаются в единице CRS (CRS без единицы записывается в метрах). Если модель была привязана в собственной единице, проверьте геопривязку объединённого файла.',
  'exportWarning.mergeConversionScale': 'Просмотрщик не может показать картографические преобразования модели «{model}» в их масштабе в общей единице. Поэтому их Scale записан так, как его понимает спецификация IFC: {ids}.',
  'exportWarning.mergeImplicitMapUnit': 'Единица карты ePSet_MapConversion в модели «{model}» остаётся неуказанной: нет ePSet_ProjectedCRS или не удалось записать MapUnit. Просмотрщик считает её метрами: {ids}.',
  'exportWarning.mergeScaleLeft': 'Свойство Scale набора ePSet_MapConversion в модели «{model}» не удалось пересчитать. Поэтому просмотрщик показывает модель в общей единице в другом масштабе: {ids}.',
} as const;
