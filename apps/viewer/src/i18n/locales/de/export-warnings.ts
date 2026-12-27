/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** German texts of the exporter's warnings (#14777). */
export const exportWarningsDe = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.andAlso': '{line} {next}',
  'exportWarning.editsLeftOut': 'Die Änderungen an der Georeferenzierung wurden nicht geschrieben. {reason}',
  'exportWarning.notExported': 'Die Georeferenzierung wurde nicht exportiert: {reason}',
  'exportWarning.sessionLeftOut': 'Die Änderungen an der Georeferenzierung aus dieser Sitzung wurden nicht geschrieben. Der Export verwendet die Georeferenzierung der Datei oder lokale Koordinaten.',
  'exportWarning.sessionLeftOutWhy': 'Die Änderungen an der Georeferenzierung aus dieser Sitzung wurden nicht geschrieben. Der Export verwendet die Georeferenzierung der Datei oder lokale Koordinaten. {reason}',
  'exportWarning.georefNoContext': 'IfcMapConversion kann nicht angelegt werden: Es gibt keinen IfcGeometricRepresentationContext für SourceCRS. IfcProjectedCRS ist davon nicht betroffen.',
  'exportWarning.georefNoCrs': 'IfcMapConversion kann nicht angelegt werden: Für TargetCRS wurde kein IfcProjectedCRS angegeben, und die Datei enthält keines. Es wurde nichts geschrieben.',
  'exportWarning.georefPartialPosition': 'IfcMapConversion kann nicht aus unvollständigen Angaben angelegt werden: Eastings, Northings und OrthogonalHeight sind alle nötig.',
  'exportWarning.georefDifferentTarget': 'IfcMapConversion verweist auf ein anderes Koordinatenreferenzsystem, etwa IfcGeographicCRS. Beim Export lässt es sich weder ändern noch ersetzen. Es wurden keine Änderungen geschrieben.',
  'exportWarning.georefAmbiguousTarget': 'IfcMapConversion hat kein gültiges Ziel. Die Datei enthält mehrere IfcProjectedCRS-Einträge. Legen Sie den gewünschten Eintrag als TargetCRS fest und versuchen Sie es erneut.',
  'exportWarning.georefPositionalTarget': 'Eine Änderung nach Position lässt TargetCRS ohne gültigen Verweis und würde die neue Verknüpfung überschreiben. Machen Sie diese Änderung rückgängig oder lassen Sie TargetCRS auf ein IfcProjectedCRS verweisen.',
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
  'exportWarning.mergeUncoveredSchema': 'Das Modell „{model}“ ({schema}) wurde mit den Längenattributen von IFC4 auf die gemeinsame Längeneinheit umgerechnet. Längen in Klassen, die es nur in {schema} gibt (z. B. Längen und Radien von Trassierungssegmenten), wurden möglicherweise nicht umgerechnet. Die Infrastrukturgeometrie sollte geprüft werden.',
  'exportWarning.mergeGeorefKept': 'Das Modell „{model}“ ist georeferenziert. Beim Umrechnen auf die gemeinsame Längeneinheit bleiben die Versätze in der Einheit des CRS (ohne Einheit wird das CRS in Metern geschrieben). Wenn das Modell in seiner eigenen Einheit georeferenziert wurde, sollte die Georeferenzierung der zusammengeführten Datei geprüft werden.',
  'exportWarning.mergeConversionScale': 'Der Viewer kann Kartenumrechnungen aus „{model}“ in der gemeinsamen Einheit nicht in ihrem eigenen Maßstab anzeigen. Der Wert Scale wird deshalb so geschrieben, wie ihn die IFC-Spezifikation versteht: {ids}.',
  'exportWarning.mergeImplicitMapUnit': 'Die Karteneinheit von ePSet_MapConversion in „{model}“ ist weiterhin nicht angegeben, weil ePSet_ProjectedCRS fehlt oder MapUnit nicht geschrieben werden konnte. Der Viewer liest sie als Meter: {ids}.',
  'exportWarning.mergeScaleLeft': 'Die Eigenschaft Scale von ePSet_MapConversion in „{model}“ konnte nicht umgerechnet werden. Der Viewer zeigt das Modell deshalb in der gemeinsamen Einheit in einem anderen Maßstab: {ids}.',
} as const;
