/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * English texts of the exporter's warnings (#14777). Each `ExportWarningCode` of `@ifc-lite/export` has one, in the words of the package. Only the lines with a list of `ids` are worded for one record or more. The lines about units of merged models name the choices of the export dialog instead of the options of the package.
 * Registered by `lib/export/export-warnings.ts`; loads with an export.
 */
export const exportWarningsEn = {
  'exportWarning.ofModel': '{model}: {warning}',
  'exportWarning.andAlso': '{line} {next}',
  'exportWarning.editsLeftOut': 'Georeferencing edits were not written. {reason}',
  'exportWarning.notExported': 'Georeferencing was not exported: {reason}',
  'exportWarning.sessionLeftOut': 'Session georeferencing edits were not written; the export uses the file\'s own georeferencing or local coordinates.',
  'exportWarning.sessionLeftOutWhy': 'Session georeferencing edits were not written; the export uses the file\'s own georeferencing or local coordinates. {reason}',
  'exportWarning.georefNoContext': 'Cannot create IfcMapConversion: no IfcGeometricRepresentationContext is available to reference as SourceCRS. The IfcProjectedCRS is unaffected.',
  'exportWarning.georefNoCrs': 'Cannot create IfcMapConversion: no IfcProjectedCRS was requested and none exists in the file to reference as TargetCRS. Nothing was written.',
  'exportWarning.georefPartialPosition': 'Cannot create IfcMapConversion from a partial edit: Eastings, Northings and OrthogonalHeight are all required.',
  'exportWarning.georefDifferentTarget': 'IfcMapConversion targets another coordinate reference system, such as IfcGeographicCRS. This export cannot edit or replace it. No changes were written.',
  'exportWarning.georefAmbiguousTarget': 'IfcMapConversion has no valid target. The file contains several IfcProjectedCRS records. Set TargetCRS to the intended record and try again.',
  'exportWarning.georefPositionalTarget': 'An edit by position leaves TargetCRS without a valid reference and would overwrite the new link. Undo that edit or point TargetCRS at an IfcProjectedCRS.',
  'exportWarning.georefNoPosition': 'No position was given for the new IfcProjectedCRS.',
  'exportWarning.georefIfc2x3': 'Georeferencing creation and editing requires IFC4 or newer. IFC2X3 does not support IfcProjectedCRS or IfcMapConversion.',
  'exportWarning.georefPartialFactors': 'Cannot write IfcMapConversionScaled: FactorX, FactorY and FactorZ are all mandatory and must be finite numbers, and the triple given was not. The factors were not written.',
  'exportWarning.georefFactorsOnUnscaled': 'Cannot write FactorX/FactorY/FactorZ onto an existing IfcMapConversion: they exist only on IfcMapConversionScaled, and this edit does not change the class. The factors were not written.',
  'exportWarning.georefScaledUndeclared': 'Cannot write IfcMapConversionScaled into a file declaring FILE_SCHEMA {schema}: that schema does not declare it (only IFC4X3 / IFC4X3_ADD2 do). FactorX/FactorY/FactorZ were not written, and the IfcMapConversion was written without them.',
  'exportWarning.georefMapUnit': 'Cannot express map unit "{unit}" as an IfcNamedUnit: only metres (with any SI prefix), FOOT and US SURVEY FOOT are supported. IfcProjectedCRS.MapUnit was left unset rather than declared as metres.',
  'exportWarning.mapUnitsTargetNotCrs': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: the target is not a retained IfcProjectedCRS. Its map units and coordinate operations were preserved.',
  'exportWarning.mapUnitsUnreadableOperation': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: a retained coordinate operation cannot be parsed safely. Its map units and coordinate operations were preserved.',
  'exportWarning.mapUnitsWkt': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: a retained WKT definition may declare its own coordinate units. Its map units and coordinate operations were preserved.',
  'exportWarning.mapUnitsUnknownUnit': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: the applicable length unit is missing, ambiguous, or unsupported. Its map units and coordinate operations were preserved.',
  'exportWarning.mapUnitsOtherOperation': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: a retained coordinate operation is not an IfcMapConversion. Its map units and coordinate operations were preserved.',
  'exportWarning.mapUnitsInvalidOperation': 'Cannot normalize IfcProjectedCRS #{id} map units to metres: a coordinate operation has invalid offsets or scale. Its map units and coordinate operations were preserved.',
  'exportWarning.mergeUncoveredSchema': 'Model "{model}" ({schema}) was normalized using the IFC4 length-attribute schema; length values on {schema}-specific entities (e.g. alignment / linear-referencing segment lengths and radii) may not have been rescaled. Verify infrastructure geometry.',
  'exportWarning.mergeGeorefKept': 'Model "{model}" carries georeferencing, whose offsets normalize leaves in the CRS unit (a CRS without one is written in metres). If the model was georeferenced in its own unit, review the merged georeference.',
  'exportWarning.mergeConversionScale': 'The viewer cannot show map conversions of "{model}" at their own scale in the merged unit, so their Scale is written as the IFC specification reads it: {ids}.',
  'exportWarning.mergeImplicitMapUnit': 'The map unit of ePSet_MapConversion in "{model}" stays implicit, with no ePSet_ProjectedCRS or no MapUnit normalize could write; the viewer reads it as metres: {ids}.',
  'exportWarning.mergeScaleLeft': 'Normalize could not rewrite the Scale property of ePSet_MapConversion in "{model}", so the viewer shows it at another scale in the merged unit: {ids}.',
  'exportWarning.mergeFederated': {
    one: '{countDisplay} model has other units than the first model ({units}). It was kept apart, with its own units.',
    other: '{countDisplay} models have other units than the first model ({units}). They were kept apart, each with its own units.',
  },
  'exportWarning.mergeSeveralProjects': 'The file therefore contains {projects} IfcProject instances, although IFC allows only one. Some programs only show the first project, or read every project in its units.',
  'exportWarning.mergeFederatedNormalize': 'To write one project in the units of the first model, choose “Normalize to first model” under “Mixed units”. This converts models with another length unit, if their units can be read. If the values already share one unit, choose “Assume shared unit”.',
  'exportWarning.mergeFederatedAngle': '“Normalize to first model” does not convert angles, so it keeps a model with another plane angle unit apart too. To merge that model into one project, export it again in the angle unit of the first model.',
  'exportWarning.mergeUnitsNotConverted': {
    one: '{countDisplay} model was merged into the project of the first model although these units differ: {units}. The merge does not convert them, so the values are now read in the units of the first model.',
    other: '{countDisplay} models were merged into the project of the first model although these units differ: {units}. The merge does not convert them, so the values are now read in the units of the first model.',
  },
  'exportWarning.unit.length': 'length',
  'exportWarning.unit.planeAngle': 'plane angle',
  'exportWarning.unit.area': 'area',
  'exportWarning.unit.volume': 'volume',
  'exportWarning.unit.list': '{units}, {next}',
} as const;
