/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Italian texts of the exporter's warnings (#14777). */
export const exportWarningsIt = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.editsLeftOut': 'Le modifiche alla georeferenziazione non sono state scritte. {reason}',
  'exportWarning.notExported': 'La georeferenziazione non è stata esportata: {reason}',
  'exportWarning.sessionLeftOut': 'Le modifiche alla georeferenziazione di questa sessione non sono state scritte. L’esportazione usa la georeferenziazione del file o coordinate locali.',
  'exportWarning.sessionLeftOutWhy': 'Le modifiche alla georeferenziazione di questa sessione non sono state scritte. L’esportazione usa la georeferenziazione del file o coordinate locali. {reason}',
  'exportWarning.georefNoContext': 'Impossibile creare IfcMapConversion: non è disponibile alcun IfcGeometricRepresentationContext per SourceCRS. IfcProjectedCRS non è interessato.',
  'exportWarning.georefNoCrs': 'Impossibile creare IfcMapConversion: per TargetCRS non è stato indicato alcun IfcProjectedCRS e il file non ne contiene. Non è stato scritto nulla.',
  'exportWarning.georefPartialPosition': 'Impossibile creare IfcMapConversion da dati incompleti: Eastings, Northings e OrthogonalHeight sono tutti necessari.',
  'exportWarning.georefNoPosition': 'Non è stata indicata alcuna posizione per il nuovo IfcProjectedCRS.',
  'exportWarning.georefIfc2x3': 'Per creare e modificare la georeferenziazione serve IFC4 o una versione più recente. IFC2X3 non supporta né IfcProjectedCRS né IfcMapConversion.',
  'exportWarning.georefPartialFactors': 'Impossibile scrivere IfcMapConversionScaled: FactorX, FactorY e FactorZ sono tutti necessari e devono essere numeri finiti, ma non lo erano. I fattori non sono stati scritti.',
  'exportWarning.georefFactorsOnUnscaled': 'Impossibile scrivere FactorX, FactorY e FactorZ in un IfcMapConversion esistente: esistono solo in IfcMapConversionScaled e questa modifica non cambia la classe. I fattori non sono stati scritti.',
  'exportWarning.georefScaledUndeclared': 'Impossibile scrivere IfcMapConversionScaled in un file con FILE_SCHEMA {schema}: solo IFC4X3 e IFC4X3_ADD2 conoscono questa classe. IfcMapConversion è stato scritto senza FactorX, FactorY e FactorZ.',
  'exportWarning.georefMapUnit': 'L’unità di mappa «{unit}» non può essere scritta come IfcNamedUnit: sono supportati solo i metri (con qualsiasi prefisso SI), FOOT e US SURVEY FOOT. IfcProjectedCRS.MapUnit è rimasto vuoto invece di indicare erroneamente i metri.',
  'exportWarning.mapUnitsTargetNotCrs': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: la destinazione non è un IfcProjectedCRS del file esportato. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
  'exportWarning.mapUnitsUnreadableOperation': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: un’operazione sulle coordinate del file non può essere letta in modo sicuro. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
  'exportWarning.mapUnitsWkt': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: una definizione WKT del file potrebbe indicare proprie unità delle coordinate. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
  'exportWarning.mapUnitsUnknownUnit': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: l’unità di lunghezza applicabile manca, è ambigua o non è supportata. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
  'exportWarning.mapUnitsOtherOperation': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: un’operazione sulle coordinate del file non è un IfcMapConversion. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
  'exportWarning.mapUnitsInvalidOperation': 'Impossibile convertire in metri le unità di mappa di IfcProjectedCRS #{id}: un’operazione sulle coordinate ha spostamenti o una scala non validi. Le unità di mappa e le operazioni sulle coordinate sono rimaste invariate.',
} as const;
