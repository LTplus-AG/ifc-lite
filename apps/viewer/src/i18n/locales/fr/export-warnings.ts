/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** French texts of the exporter's warnings (#14777). */
export const exportWarningsFr = {
  'exportWarning.ofModel': '{model} : {warning}',
  'exportWarning.andAlso': '{line} {next}',
  'exportWarning.editsLeftOut': 'Les modifications du géoréférencement n’ont pas été écrites. {reason}',
  'exportWarning.notExported': 'Le géoréférencement n’a pas été exporté : {reason}',
  'exportWarning.sessionLeftOut': 'Les modifications du géoréférencement de cette session n’ont pas été écrites. L’export utilise le géoréférencement du fichier ou des coordonnées locales.',
  'exportWarning.sessionLeftOutWhy': 'Les modifications du géoréférencement de cette session n’ont pas été écrites. L’export utilise le géoréférencement du fichier ou des coordonnées locales. {reason}',
  'exportWarning.georefNoContext': 'Impossible de créer IfcMapConversion : aucun IfcGeometricRepresentationContext n’est disponible pour SourceCRS. IfcProjectedCRS n’est pas concerné.',
  'exportWarning.georefNoCrs': 'Impossible de créer IfcMapConversion : aucun IfcProjectedCRS n’a été indiqué pour TargetCRS et le fichier n’en contient pas. Rien n’a été écrit.',
  'exportWarning.georefPartialPosition': 'Impossible de créer IfcMapConversion à partir de données incomplètes : Eastings, Northings et OrthogonalHeight sont tous nécessaires.',
  'exportWarning.georefDifferentTarget': 'IfcMapConversion pointe vers un autre système de référence de coordonnées, tel que IfcGeographicCRS. Cet export ne peut ni le modifier ni le remplacer. Aucune modification n’a été écrite.',
  'exportWarning.georefAmbiguousTarget': 'IfcMapConversion n’a pas de cible valide. Le fichier contient plusieurs enregistrements IfcProjectedCRS. Faites pointer TargetCRS vers celui qui convient et réessayez.',
  'exportWarning.georefPositionalTarget': 'Une modification par position laisse TargetCRS sans référence valide et écraserait le nouveau lien. Annulez cette modification ou faites pointer TargetCRS vers un IfcProjectedCRS.',
  'exportWarning.georefNoPosition': 'Aucune position n’a été indiquée pour le nouvel IfcProjectedCRS.',
  'exportWarning.georefIfc2x3': 'La création et la modification du géoréférencement nécessitent IFC4 ou une version plus récente. IFC2X3 ne prend en charge ni IfcProjectedCRS ni IfcMapConversion.',
  'exportWarning.georefPartialFactors': 'Impossible d’écrire IfcMapConversionScaled : FactorX, FactorY et FactorZ sont tous nécessaires et doivent être des nombres finis, ce qui n’était pas le cas. Les facteurs n’ont pas été écrits.',
  'exportWarning.georefFactorsOnUnscaled': 'Impossible d’écrire FactorX, FactorY et FactorZ dans un IfcMapConversion existant : ils n’existent que dans IfcMapConversionScaled et cette modification ne change pas la classe. Les facteurs n’ont pas été écrits.',
  'exportWarning.georefScaledUndeclared': 'Impossible d’écrire IfcMapConversionScaled dans un fichier dont le FILE_SCHEMA est {schema} : seuls IFC4X3 et IFC4X3_ADD2 connaissent cette classe. IfcMapConversion a été écrit sans FactorX, FactorY et FactorZ.',
  'exportWarning.georefMapUnit': 'L’unité de carte « {unit} » ne peut pas être écrite comme IfcNamedUnit : seuls les mètres (avec tout préfixe SI), FOOT et US SURVEY FOOT sont pris en charge. IfcProjectedCRS.MapUnit est resté vide au lieu d’indiquer des mètres à tort.',
  'exportWarning.mapUnitsTargetNotCrs': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : la cible n’est pas un IfcProjectedCRS du fichier exporté. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mapUnitsUnreadableOperation': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : une opération de coordonnées du fichier ne peut pas être lue de façon sûre. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mapUnitsWkt': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : une définition WKT du fichier peut indiquer ses propres unités de coordonnées. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mapUnitsUnknownUnit': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : l’unité de longueur applicable est absente, ambiguë ou non prise en charge. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mapUnitsOtherOperation': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : une opération de coordonnées du fichier n’est pas un IfcMapConversion. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mapUnitsInvalidOperation': 'Impossible de convertir en mètres les unités de carte d’IfcProjectedCRS #{id} : une opération de coordonnées a des décalages ou une échelle non valides. Les unités de carte et les opérations de coordonnées sont restées inchangées.',
  'exportWarning.mergeUncoveredSchema': 'Le modèle « {model} » ({schema}) a été converti dans l’unité de longueur commune selon les attributs de longueur d’IFC4. Les longueurs des classes propres à {schema} (par exemple les longueurs et rayons des segments de tracé) n’ont peut-être pas été converties. Vérifiez la géométrie des infrastructures.',
  'exportWarning.mergeGeorefKept': 'Le modèle « {model} » est géoréférencé. Lors de la conversion dans l’unité de longueur commune, les décalages restent dans l’unité du CRS (un CRS sans unité est écrit en mètres). Si le modèle a été géoréférencé dans sa propre unité, vérifiez le géoréférencement du fichier fusionné.',
  'exportWarning.mergeConversionScale': 'La visionneuse ne peut pas afficher des conversions cartographiques de « {model} » à leur propre échelle dans l’unité commune. Leur Scale est donc écrit selon la spécification IFC : {ids}.',
  'exportWarning.mergeImplicitMapUnit': 'L’unité de carte d’ePSet_MapConversion dans « {model} » reste non indiquée, car ePSet_ProjectedCRS est absent ou MapUnit n’a pas pu être écrit. La visionneuse la lit comme des mètres : {ids}.',
  'exportWarning.mergeScaleLeft': 'La propriété Scale d’ePSet_MapConversion dans « {model} » n’a pas pu être convertie. La visionneuse affiche donc le modèle à une autre échelle dans l’unité commune : {ids}.',
} as const;
