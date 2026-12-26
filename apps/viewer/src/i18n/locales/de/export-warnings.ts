/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** German texts of the exporter's warnings (#14777). */
export const exportWarningsDe = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.editsLeftOut': 'Die Änderungen an der Georeferenzierung wurden nicht geschrieben. {reason}',
  'exportWarning.notExported': 'Die Georeferenzierung wurde nicht exportiert: {reason}',
  'exportWarning.sessionLeftOut': 'Die Änderungen an der Georeferenzierung aus dieser Sitzung wurden nicht geschrieben. Der Export verwendet die Georeferenzierung der Datei oder lokale Koordinaten.',
  'exportWarning.sessionLeftOutWhy': 'Die Änderungen an der Georeferenzierung aus dieser Sitzung wurden nicht geschrieben. Der Export verwendet die Georeferenzierung der Datei oder lokale Koordinaten. {reason}',
  'exportWarning.georefNoContext': 'IfcMapConversion kann nicht angelegt werden: Es gibt keinen IfcGeometricRepresentationContext für SourceCRS. IfcProjectedCRS ist davon nicht betroffen.',
  'exportWarning.georefNoCrs': 'IfcMapConversion kann nicht angelegt werden: Für TargetCRS wurde kein IfcProjectedCRS angegeben, und die Datei enthält keines. Es wurde nichts geschrieben.',
  'exportWarning.georefPartialPosition': 'IfcMapConversion kann nicht aus unvollständigen Angaben angelegt werden: Eastings, Northings und OrthogonalHeight sind alle nötig.',
  'exportWarning.georefNoPosition': 'Für das neue IfcProjectedCRS wurde keine Position angegeben.',
  'exportWarning.georefIfc2x3': 'Georeferenzierung lässt sich erst ab IFC4 anlegen und bearbeiten. IFC2X3 unterstützt weder IfcProjectedCRS noch IfcMapConversion.',
  'exportWarning.georefPartialFactors': 'IfcMapConversionScaled kann nicht geschrieben werden: FactorX, FactorY und FactorZ sind alle nötig und müssen endliche Zahlen sein. Das war hier nicht der Fall. Die Faktoren wurden nicht geschrieben.',
  'exportWarning.georefFactorsOnUnscaled': 'FactorX, FactorY und FactorZ können nicht in eine vorhandene IfcMapConversion geschrieben werden: Es gibt sie nur bei IfcMapConversionScaled, und diese Änderung wechselt die Klasse nicht. Die Faktoren wurden nicht geschrieben.',
  'exportWarning.georefScaledUndeclared': 'IfcMapConversionScaled kann nicht in eine Datei mit dem FILE_SCHEMA {schema} geschrieben werden: Nur IFC4X3 und IFC4X3_ADD2 kennen diese Klasse. Die IfcMapConversion wurde ohne FactorX, FactorY und FactorZ geschrieben.',
  'exportWarning.georefMapUnit': 'Die Karteneinheit „{unit}“ lässt sich nicht als IfcNamedUnit schreiben: Unterstützt werden nur Meter (mit jedem SI-Präfix), FOOT und US SURVEY FOOT. IfcProjectedCRS.MapUnit blieb leer, statt fälschlich Meter anzugeben.',
  'exportWarning.mapUnitsTargetNotCrs': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Das Ziel ist kein IfcProjectedCRS der exportierten Datei. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
  'exportWarning.mapUnitsUnreadableOperation': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Eine Koordinatenoperation der Datei ist nicht sicher lesbar. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
  'exportWarning.mapUnitsWkt': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Eine WKT-Definition der Datei gibt möglicherweise eigene Koordinateneinheiten an. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
  'exportWarning.mapUnitsUnknownUnit': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Die maßgebende Längeneinheit fehlt, ist mehrdeutig oder wird nicht unterstützt. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
  'exportWarning.mapUnitsOtherOperation': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Eine Koordinatenoperation der Datei ist keine IfcMapConversion. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
  'exportWarning.mapUnitsInvalidOperation': 'Die Karteneinheiten von IfcProjectedCRS #{id} können nicht in Meter umgerechnet werden: Eine Koordinatenoperation hat ungültige Versätze oder einen ungültigen Maßstab. Karteneinheiten und Koordinatenoperationen blieben unverändert.',
} as const;
