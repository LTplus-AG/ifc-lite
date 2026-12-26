/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Russian texts of the exporter's warnings (#14777). */
export const exportWarningsRu = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.editsLeftOut': 'Изменения геопривязки не записаны. {reason}',
  'exportWarning.notExported': 'Геопривязка не экспортирована: {reason}',
  'exportWarning.sessionLeftOut': 'Изменения геопривязки из этого сеанса не записаны. При экспорте используется геопривязка файла или локальные координаты.',
  'exportWarning.sessionLeftOutWhy': 'Изменения геопривязки из этого сеанса не записаны. При экспорте используется геопривязка файла или локальные координаты. {reason}',
  'exportWarning.georefNoContext': 'Не удалось создать IfcMapConversion: нет IfcGeometricRepresentationContext для SourceCRS. IfcProjectedCRS это не затрагивает.',
  'exportWarning.georefNoCrs': 'Не удалось создать IfcMapConversion: для TargetCRS не указан IfcProjectedCRS, и в файле его нет. Ничего не записано.',
  'exportWarning.georefPartialPosition': 'Не удалось создать IfcMapConversion по неполным данным: нужны Eastings, Northings и OrthogonalHeight.',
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
} as const;
