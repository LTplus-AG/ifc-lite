/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Measure-kind compatibility for edited properties (#14996).
 *
 * When a property edit changes the IFC measure kind (for example
 * `IFCLENGTHMEASURE` -> `IFCMASSMEASURE`, or `Real` -> `Label`), any unit
 * inherited from the base property belongs to the old kind and must be dropped
 * unless the edit explicitly names a new unit. When the measure kind stays the
 * same (for example `IFCLENGTHMEASURE` -> `IFCPOSITIVELENGTHMEASURE`, or a
 * value-only edit within the same value-type family), the inherited unit stays.
 * Only a number takes over a unit; text, booleans and logical values never do.
 *
 * Mirrors `MEASURE_TABLE` in `@ifc-lite/parser/src/project-units-symbols.ts`
 * because `@ifc-lite/parser` depends on `@ifc-lite/mutations` and cannot be
 * imported here; parity is pinned by a test in `@ifc-lite/export`.
 */

import { PropertyValueType } from '@ifc-lite/data';

const MEASURE_UNIT_KIND: Readonly<Record<string, string>> = {
  // Length family
  LENGTHMEASURE: 'LENGTHUNIT',
  POSITIVELENGTHMEASURE: 'LENGTHUNIT',
  NONNEGATIVELENGTHMEASURE: 'LENGTHUNIT',
  AREAMEASURE: 'AREAUNIT',
  VOLUMEMEASURE: 'VOLUMEUNIT',
  MASSMEASURE: 'MASSUNIT',
  TIMEMEASURE: 'TIMEUNIT',
  PLANEANGLEMEASURE: 'PLANEANGLEUNIT',
  POSITIVEPLANEANGLEMEASURE: 'PLANEANGLEUNIT',
  SOLIDANGLEMEASURE: 'SOLIDANGLEUNIT',
  THERMODYNAMICTEMPERATUREMEASURE: 'THERMODYNAMICTEMPERATUREUNIT',
  // Named SI (special-name) units
  ELECTRICCURRENTMEASURE: 'ELECTRICCURRENTUNIT',
  ELECTRICVOLTAGEMEASURE: 'ELECTRICVOLTAGEUNIT',
  ELECTRICRESISTANCEMEASURE: 'ELECTRICRESISTANCEUNIT',
  ELECTRICCAPACITANCEMEASURE: 'ELECTRICCAPACITANCEUNIT',
  ELECTRICCHARGEMEASURE: 'ELECTRICCHARGEUNIT',
  ELECTRICCONDUCTANCEMEASURE: 'ELECTRICCONDUCTANCEUNIT',
  POWERMEASURE: 'POWERUNIT',
  ENERGYMEASURE: 'ENERGYUNIT',
  FORCEMEASURE: 'FORCEUNIT',
  PRESSUREMEASURE: 'PRESSUREUNIT',
  FREQUENCYMEASURE: 'FREQUENCYUNIT',
  INDUCTANCEMEASURE: 'INDUCTANCEUNIT',
  ILLUMINANCEMEASURE: 'ILLUMINANCEUNIT',
  LUMINOUSFLUXMEASURE: 'LUMINOUSFLUXUNIT',
  LUMINOUSINTENSITYMEASURE: 'LUMINOUSINTENSITYUNIT',
  MAGNETICFLUXMEASURE: 'MAGNETICFLUXUNIT',
  MAGNETICFLUXDENSITYMEASURE: 'MAGNETICFLUXDENSITYUNIT',
  AMOUNTOFSUBSTANCEMEASURE: 'AMOUNTOFSUBSTANCEUNIT',
  ABSORBEDDOSEMEASURE: 'ABSORBEDDOSEUNIT',
  DOSEEQUIVALENTMEASURE: 'DOSEEQUIVALENTUNIT',
  RADIOACTIVITYMEASURE: 'RADIOACTIVITYUNIT',
  // Derived units
  VOLUMETRICFLOWRATEMEASURE: 'VOLUMETRICFLOWRATEUNIT',
  MASSFLOWRATEMEASURE: 'MASSFLOWRATEUNIT',
  MASSDENSITYMEASURE: 'MASSDENSITYUNIT',
  MASSPERLENGTHMEASURE: 'MASSPERLENGTHUNIT',
  LINEARVELOCITYMEASURE: 'LINEARVELOCITYUNIT',
  ACCELERATIONMEASURE: 'ACCELERATIONUNIT',
  ANGULARVELOCITYMEASURE: 'ANGULARVELOCITYUNIT',
  ROTATIONALFREQUENCYMEASURE: 'ROTATIONALFREQUENCYUNIT',
  TORQUEMEASURE: 'TORQUEUNIT',
  LINEARFORCEMEASURE: 'LINEARFORCEUNIT',
  PLANARFORCEMEASURE: 'PLANARFORCEUNIT',
  LINEARSTIFFNESSMEASURE: 'LINEARSTIFFNESSUNIT',
  ROTATIONALSTIFFNESSMEASURE: 'ROTATIONALSTIFFNESSUNIT',
  MODULUSOFELASTICITYMEASURE: 'MODULUSOFELASTICITYUNIT',
  SHEARMODULUSMEASURE: 'SHEARMODULUSUNIT',
  THERMALTRANSMITTANCEMEASURE: 'THERMALTRANSMITTANCEUNIT',
  THERMALCONDUCTIVITYMEASURE: 'THERMALCONDUCTANCEUNIT',
  THERMALRESISTANCEMEASURE: 'THERMALRESISTANCEUNIT',
  THERMALADMITTANCEMEASURE: 'THERMALADMITTANCEUNIT',
  THERMALEXPANSIONCOEFFICIENTMEASURE: 'THERMALEXPANSIONCOEFFICIENTUNIT',
  SPECIFICHEATCAPACITYMEASURE: 'SPECIFICHEATCAPACITYUNIT',
  HEATFLUXDENSITYMEASURE: 'HEATFLUXDENSITYUNIT',
  HEATINGVALUEMEASURE: 'HEATINGVALUEUNIT',
  DYNAMICVISCOSITYMEASURE: 'DYNAMICVISCOSITYUNIT',
  KINEMATICVISCOSITYMEASURE: 'KINEMATICVISCOSITYUNIT',
  MOMENTOFINERTIAMEASURE: 'MOMENTOFINERTIAUNIT',
  SECTIONMODULUSMEASURE: 'SECTIONMODULUSUNIT',
  SECTIONALAREAINTEGRALMEASURE: 'SECTIONAREAINTEGRALUNIT',
  WARPINGCONSTANTMEASURE: 'WARPINGCONSTANTUNIT',
  WARPINGMOMENTMEASURE: 'WARPINGMOMENTUNIT',
  LINEARMOMENTMEASURE: 'LINEARMOMENTUNIT',
  AREADENSITYMEASURE: 'AREADENSITYUNIT',
  CURVATUREMEASURE: 'CURVATUREUNIT',
  MOLECULARWEIGHTMEASURE: 'MOLECULARWEIGHTUNIT',
  IONCONCENTRATIONMEASURE: 'IONCONCENTRATIONUNIT',
  MOISTUREDIFFUSIVITYMEASURE: 'MOISTUREDIFFUSIVITYUNIT',
  VAPORPERMEABILITYMEASURE: 'VAPORPERMEABILITYUNIT',
  ISOTHERMALMOISTURECAPACITYMEASURE: 'ISOTHERMALMOISTURECAPACITYUNIT',
  TEMPERATUREGRADIENTMEASURE: 'TEMPERATUREGRADIENTUNIT',
  TEMPERATURERATEOFCHANGEMEASURE: 'TEMPERATURERATEOFCHANGEUNIT',
  SOUNDPOWERMEASURE: 'SOUNDPOWERUNIT',
  SOUNDPOWERLEVELMEASURE: 'SOUNDPOWERLEVELUNIT',
  SOUNDPRESSUREMEASURE: 'SOUNDPRESSUREUNIT',
  SOUNDPRESSURELEVELMEASURE: 'SOUNDPRESSURELEVELUNIT',
  MODULUSOFSUBGRADEREACTIONMEASURE: 'MODULUSOFSUBGRADEREACTIONUNIT',
  MODULUSOFLINEARSUBGRADEREACTIONMEASURE: 'MODULUSOFLINEARSUBGRADEREACTIONUNIT',
  MODULUSOFROTATIONALSUBGRADEREACTIONMEASURE: 'MODULUSOFROTATIONALSUBGRADEREACTIONUNIT',
  ROTATIONALMASSMEASURE: 'ROTATIONALMASSUNIT',
  INTEGERCOUNTRATEMEASURE: 'INTEGERCOUNTRATEUNIT',
  LUMINOUSINTENSITYDISTRIBUTIONMEASURE: 'LUMINOUSINTENSITYDISTRIBUTIONUNIT',
  // Monetary
  MONETARYMEASURE: 'MONETARY',
  // Ratio family (all express a ratio and share the same kind)
  RATIOMEASURE: 'RATIO',
  NORMALISEDRATIOMEASURE: 'RATIO',
  POSITIVERATIOMEASURE: 'RATIO',
  // Generic numeric types share one kind so whole-number/fraction edits never drop a generic property's unit (#14996)
  REAL: 'NUMBER',
  INTEGER: 'NUMBER',
};

const EXTRA_NUMERIC_TYPES = new Set([
  'REAL', 'INTEGER', 'COUNTMEASURE', 'NUMERICMEASURE',
  'POSITIVEINTEGER', 'NONNEGATIVEINTEGER', 'PARAMETERVALUE', 'CONTEXTDEPENDENTMEASURE',
]);
const INTEGER_ONLY_TYPES = new Set(['INTEGER', 'COUNTMEASURE', 'POSITIVEINTEGER', 'NONNEGATIVEINTEGER', 'INTEGERCOUNTRATEMEASURE']);

function dataTypeKey(dataType: string | undefined): string | undefined {
  const trimmed = dataType?.trim();
  if (!trimmed) return undefined;
  const up = trimmed.toUpperCase();
  return up.startsWith('IFC') ? up.slice(3) : up;
}

/** Canonical measure kind of an IFC value/measure dataType token, or `undefined` when absent. */
export function propertyMeasureKind(dataType: string | undefined): string | undefined {
  const key = dataTypeKey(dataType);
  return key === undefined ? undefined : MEASURE_UNIT_KIND[key] ?? key;
}

/** Broad value-type family: strings share one family and Real/Integer share `'number'` so whole-number edits keep numeric measure types and units. */
export function valueTypeFamily(type: PropertyValueType | undefined): string | undefined {
  if (type === undefined) return undefined;
  switch (type) {
    case PropertyValueType.String:
    case PropertyValueType.Label:
    case PropertyValueType.Identifier:
    case PropertyValueType.Text:
      return 'string';
    case PropertyValueType.Real:
    case PropertyValueType.Integer:
      return 'number';
    case PropertyValueType.Boolean:
      return 'boolean';
    case PropertyValueType.Logical:
      return 'logical';
    case PropertyValueType.Enum:
      return 'enum';
    case PropertyValueType.Reference:
      return 'reference';
    case PropertyValueType.List:
      return 'list';
    default:
      return String(type);
  }
}

/** Effective family of a base property: a list/string row carrying a numeric IFC measure `dataType` (e.g. `IFCPROPERTYLISTVALUE` of `IFCLENGTHMEASURE`) counts as `'number'` (#14996). */
function effectiveBaseFamily(baseType: PropertyValueType | undefined, baseDataType: string | undefined): string | undefined {
  const key = dataTypeKey(baseDataType);
  if (key !== undefined && (key in MEASURE_UNIT_KIND || EXTRA_NUMERIC_TYPES.has(key))) return 'number';
  return valueTypeFamily(baseType);
}

/** Whether a base property's type or numeric measure `dataType` is Real-valued (so whole-number `Integer` edits stay `Real`). */
export function isRealValuedProperty(baseType: PropertyValueType | undefined, baseDataType: string | undefined): boolean {
  if (baseType === PropertyValueType.Real) return true;
  const key = dataTypeKey(baseDataType);
  return key !== undefined && (key in MEASURE_UNIT_KIND || EXTRA_NUMERIC_TYPES.has(key)) && !INTEGER_ONLY_TYPES.has(key);
}

/** Whether an edit that omits `dataType` may inherit `base.dataType`. */
export function keepsPropertyDataType(
  baseType: PropertyValueType | undefined,
  nextType: PropertyValueType | undefined,
  nextDataType: string | undefined,
  baseDataType?: string,
): boolean {
  if (nextDataType !== undefined) return false;
  if (nextType === undefined) return true;
  const baseFamily = effectiveBaseFamily(baseType, baseDataType);
  if (baseFamily === undefined) return true;
  return baseFamily === valueTypeFamily(nextType);
}

/** Whether an edit leaves the kind of measure and the value-type family of the prior/base property as they were. */
export function keepsPropertyKind(
  baseType: PropertyValueType | undefined,
  baseDataType: string | undefined,
  nextType: PropertyValueType | undefined,
  nextDataType: string | undefined,
  baseValue?: unknown,
): boolean {
  const nextFamily = valueTypeFamily(nextType);
  // An unset STEP NominalValue (`$`) extracts as String + null with no dataType while keeping its authored Unit:
  // filling it with a number (with or without a numeric dataType such as IfcReal or IfcLengthMeasure) keeps that unit (#14996).
  if (
    baseValue === null &&
    baseDataType === undefined &&
    baseType === PropertyValueType.String &&
    nextFamily === 'number' &&
    (nextDataType === undefined || effectiveBaseFamily(undefined, nextDataType) === 'number')
  ) {
    return true;
  }
  const nextKind = propertyMeasureKind(nextDataType);
  const baseFamily = effectiveBaseFamily(baseType, baseDataType);
  if (nextKind !== undefined) {
    const baseKind = propertyMeasureKind(baseDataType);
    if (baseKind === undefined) return false;
    if (
      baseFamily !== undefined &&
      nextType !== undefined &&
      baseFamily !== nextFamily &&
      nextType !== PropertyValueType.Real &&
      nextType !== PropertyValueType.Integer
    ) {
      return false;
    }
    return baseKind === nextKind;
  }
  if (baseFamily === undefined || nextType === undefined) return true;
  return baseFamily === nextFamily;
}

/** Whether an edit that omits `unit` may inherit a unit from the prior/base property. Only a number does. A property
 * cleared as a number or a text is written `$`: it holds no value of another kind, so it is still in its unit, unless
 * the edit names a measure of another kind. A text type names none. */
export function keepsPropertyUnit(
  baseType: PropertyValueType | undefined,
  baseDataType: string | undefined,
  nextType: PropertyValueType | undefined,
  nextDataType: string | undefined,
  baseValue: unknown,
  nextValue: unknown,
): boolean {
  const family = valueTypeFamily(nextType) ?? effectiveBaseFamily(baseType, baseDataType);
  const cleared = (nextValue === null || nextValue === undefined) && (family === 'number' || family === 'string');
  if (cleared) {
    return effectiveBaseFamily(undefined, nextDataType) !== 'number'
      || keepsPropertyKind(baseType, baseDataType, PropertyValueType.Real, nextDataType, baseValue);
  }
  if (family !== undefined && family !== 'number') return false;
  return keepsPropertyKind(baseType, baseDataType, nextType, nextDataType, baseValue);
}
