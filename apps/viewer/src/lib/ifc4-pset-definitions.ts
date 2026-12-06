/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 Property Set Definitions
 *
 * Maps IFC entity types to their valid property sets and properties
 * according to the official IFC4 standard (ISO 16739-1:2018).
 *
 * Only includes Pset_ definitions (not Qto_ quantities).
 * Used by the property editor to validate and suggest additions.
 */

import { PropertyValueType } from '@ifc-lite/data';

export interface PsetPropertyDef {
  name: string;
  type: PropertyValueType;
  description: string;
}

export interface PsetDefinition {
  name: string;
  description: string;
  applicableTypes: string[];
  properties: PsetPropertyDef[];
  /** Schema versions this pset applies to. If undefined, applies to all. */
  schemas?: Array<'IFC2X3' | 'IFC4' | 'IFC4X3'>;
}

const { Identifier: Id, Label: Lbl, Boolean: Bool, Real, Integer: Int } = PropertyValueType;
const prop = (name: string, type: PropertyValueType, description: string): PsetPropertyDef => ({ name, type, description });
const pset = (name: string, description: string, applicableTypes: string[], properties: PsetPropertyDef[]): PsetDefinition => ({
  name, description, applicableTypes, properties,
});
const commonPset = (name: string, ifcType: string, properties: PsetPropertyDef[], applicableTypes = [ifcType]): PsetDefinition =>
  pset(name, `Properties common to the definition of all occurrences of ${ifcType}`, applicableTypes, properties);

const ALL_BUILDING_ELEMENTS = [
  'IfcWall', 'IfcWallStandardCase', 'IfcDoor', 'IfcWindow',
  'IfcSlab', 'IfcColumn', 'IfcBeam', 'IfcStair', 'IfcRamp',
  'IfcRoof', 'IfcCovering', 'IfcCurtainWall', 'IfcRailing',
  'IfcBuildingElementProxy', 'IfcFurnishingElement',
];

const C = {
  ref: prop('Reference', Id, 'Reference ID'),
  refExt: prop('Reference', Id, 'Reference ID from an external source'),
  status: prop('Status', Lbl, 'Status of the element'),
  external: prop('IsExternal', Bool, 'Whether the element is external'),
  fireRating: prop('FireRating', Lbl, 'Fire resistance rating'),
  acoustic: prop('AcousticRating', Lbl, 'Acoustic rating'),
  loadBearing: prop('LoadBearing', Bool, 'Whether the element is load bearing'),
  combustible: prop('Combustible', Bool, 'Whether the material is combustible'),
  flameSpread: prop('SurfaceSpreadOfFlame', Lbl, 'Surface spread of flame'),
  uValue: prop('ThermalTransmittance', Real, 'Thermal transmittance (U-value)'),
  handicap: prop('HandicapAccessible', Bool, 'Whether accessible for handicapped persons'),
  fireExit: prop('FireExit', Bool, 'Whether designated as fire exit'),
  guardRail: prop('HasGuardRail', Bool, 'Whether has guard rail'),
  headroom: prop('RequiredHeadroom', Real, 'Required headroom clearance (m)'),
  glazing: prop('GlazingAreaFraction', Real, 'Fraction of glazing area (0-1)'),
  slope: prop('Slope', Real, 'Slope angle (degrees)'),
  roll: prop('Roll', Real, 'Roll angle (degrees)'),
  sprinkler: prop('SprinklerProtection', Bool, 'Whether has sprinkler protection'),
  sprinklerAuto: prop('SprinklerProtectionAutomatic', Bool, 'Whether sprinkler is automatic'),
  occupancyType: prop('OccupancyType', Lbl, 'Type of occupancy'),
  grossPlanned: prop('GrossPlannedArea', Real, 'Gross planned area (m²)'),
};

const PSET_DEFINITIONS: PsetDefinition[] = [
  commonPset('Pset_WallCommon', 'IfcWall', [
    C.refExt,
    prop('Status', Lbl, 'Status of the element (New, Existing, Demolish, Temporary)'),
    prop('AcousticRating', Lbl, 'Acoustic rating for this element'),
    C.fireRating, C.combustible,
    prop('SurfaceSpreadOfFlame', Lbl, 'Surface spread of flame classification'),
    prop('ThermalTransmittance', Real, 'Thermal transmittance (U-value) in W/(m²·K)'),
    prop('IsExternal', Bool, 'Whether the element is external (part of the outer shell)'),
    C.loadBearing,
    prop('ExtendToStructure', Bool, 'Whether the wall extends to the structure above'),
  ], ['IfcWall', 'IfcWallStandardCase', 'IfcCurtainWall']),
  commonPset('Pset_DoorCommon', 'IfcDoor', [
    C.refExt, C.status, C.external, C.fireRating, C.acoustic,
    prop('SecurityRating', Lbl, 'Security rating'),
    C.handicap, C.fireExit,
    prop('SelfClosing', Bool, 'Whether self-closing'),
    prop('SmokeStop', Bool, 'Whether designed to prevent smoke passage'),
    C.glazing,
    prop('HasDrive', Bool, 'Whether an automatic drive is provided'),
  ]),
  pset('Pset_DoorWindowGlazingType', 'Properties for door/window glazing', ['IfcDoor', 'IfcWindow'], [
    prop('GlassLayers', Int, 'Number of glass layers'),
    prop('GlassThickness1', Real, 'Thickness of first glass layer (mm)'),
    prop('GlassThickness2', Real, 'Thickness of second glass layer (mm)'),
    prop('GlassThickness3', Real, 'Thickness of third glass layer (mm)'),
    prop('FillGas', Lbl, 'Fill gas type (Air, Argon, Krypton)'),
    prop('GlassColour', Lbl, 'Glass colour'),
    prop('IsTempered', Bool, 'Whether glass is tempered'),
    prop('IsLaminated', Bool, 'Whether glass is laminated'),
    prop('IsCoated', Bool, 'Whether glass is coated'),
    prop('IsWired', Bool, 'Whether glass is wired'),
  ]),
  commonPset('Pset_WindowCommon', 'IfcWindow', [
    C.refExt, C.status, C.external, C.fireRating, C.acoustic, C.uValue, C.glazing,
    prop('HasSillExternal', Bool, 'Whether has external sill'),
    prop('HasSillInternal', Bool, 'Whether has internal sill'),
    prop('HasDrive', Bool, 'Whether has automatic drive'),
    prop('SmokeStop', Bool, 'Whether prevents smoke passage'),
    prop('Infiltration', Real, 'Air infiltration rate'),
  ]),
  commonPset('Pset_SlabCommon', 'IfcSlab', [
    C.ref, C.status, C.acoustic, C.fireRating, C.combustible, C.flameSpread, C.uValue, C.external, C.loadBearing,
    prop('PitchAngle', Real, 'Pitch angle of the slab (degrees)'),
  ]),
  commonPset('Pset_ColumnCommon', 'IfcColumn', [C.ref, C.status, C.slope, C.roll, C.external, C.loadBearing, C.fireRating]),
  commonPset('Pset_BeamCommon', 'IfcBeam', [
    C.ref, C.status, prop('Span', Real, 'Clear span of the beam (m)'), C.slope, C.roll, C.external, C.loadBearing, C.fireRating,
  ]),
  commonPset('Pset_StairCommon', 'IfcStair', [
    C.ref, C.status,
    prop('NumberOfRiser', Int, 'Number of risers'),
    prop('NumberOfTreads', Int, 'Number of treads'),
    prop('RiserHeight', Real, 'Riser height (mm)'),
    prop('TreadLength', Real, 'Tread length (mm)'),
    C.handicap, C.guardRail, C.external, C.fireRating, C.fireExit, C.headroom,
  ]),
  commonPset('Pset_RampCommon', 'IfcRamp', [
    C.ref, C.status, C.handicap, C.guardRail, C.external, C.fireRating, C.fireExit,
    prop('RequiredSlope', Real, 'Required slope for the ramp'), C.headroom,
  ]),
  commonPset('Pset_RoofCommon', 'IfcRoof', [
    C.ref, C.status, C.external, C.fireRating, C.uValue, C.acoustic,
    prop('ProjectedArea', Real, 'Projected area of the roof (m²)'),
    prop('TotalArea', Real, 'Total surface area of the roof (m²)'),
  ]),
  commonPset('Pset_CoveringCommon', 'IfcCovering', [
    C.ref, C.status, C.acoustic, C.fireRating,
    prop('FlammabilityRating', Lbl, 'Flammability rating'),
    prop('FragilityRating', Lbl, 'Fragility rating'),
    C.combustible, C.flameSpread,
    prop('Finish', Lbl, 'Finish material description'),
    prop('TotalThickness', Real, 'Total thickness (mm)'),
    C.external,
  ]),
  commonPset('Pset_RailingCommon', 'IfcRailing', [
    C.ref, C.status,
    prop('Height', Real, 'Height of the railing (mm)'),
    prop('Diameter', Real, 'Diameter of railing profile (mm)'),
    C.external, C.fireRating,
  ]),
  commonPset('Pset_SpaceCommon', 'IfcSpace', [
    C.ref,
    prop('IsExternal', Bool, 'Whether the space is external'),
    C.grossPlanned,
    prop('NetPlannedArea', Real, 'Net planned area (m²)'),
    prop('PubliclyAccessible', Bool, 'Whether publicly accessible'),
    prop('HandicapAccessible', Bool, 'Whether accessible for handicapped'),
    prop('Category', Lbl, 'Category of space (office, circulation, etc.)'),
  ]),
  pset('Pset_SpaceFireSafetyRequirements', 'Fire safety requirements for spaces', ['IfcSpace'], [
    prop('FireRiskFactor', Lbl, 'Fire risk classification'),
    prop('FlammableStorage', Bool, 'Whether flammable materials stored'),
    prop('FireExit', Bool, 'Whether space has fire exit'),
    C.sprinkler, C.sprinklerAuto,
    prop('AirPressurization', Bool, 'Whether has air pressurization'),
  ]),
  pset('Pset_SpaceOccupancyRequirements', 'Occupancy requirements for spaces', ['IfcSpace'], [
    C.occupancyType,
    prop('OccupancyNumber', Int, 'Number of occupants'),
    prop('OccupancyNumberPeak', Int, 'Peak occupancy number'),
    prop('OccupancyTimePerDay', Real, 'Occupancy time per day (hours)'),
    prop('AreaPerOccupant', Real, 'Area per occupant (m²)'),
    prop('MinimumHeadroom', Real, 'Minimum headroom requirement (m)'),
    prop('IsOutlookDesirable', Bool, 'Whether outlook is desirable'),
  ]),
  commonPset('Pset_BuildingStoreyCommon', 'IfcBuildingStorey', [
    prop('EntranceLevel', Bool, 'Whether this is the entrance level'),
    prop('AboveGround', Bool, 'Whether storey is above ground'),
    C.sprinkler, C.sprinklerAuto,
    prop('LoadBearingCapacity', Real, 'Load bearing capacity (kN/m²)'),
    prop('GrossAreaPlanned', Real, 'Gross planned area (m²)'),
    prop('NetAreaPlanned', Real, 'Net planned area (m²)'),
  ]),
  commonPset('Pset_BuildingCommon', 'IfcBuilding', [
    prop('BuildingID', Id, 'Identifier of the building'),
    prop('IsPermanentID', Bool, 'Whether BuildingID is permanent'),
    prop('ConstructionMethod', Lbl, 'Construction method'),
    C.occupancyType,
    prop('NumberOfStoreys', Int, 'Total number of storeys'),
    prop('YearOfConstruction', Int, 'Year of construction'),
    prop('YearOfLastRefurbishment', Int, 'Year of last refurbishment'),
    prop('IsLandmarked', Bool, 'Whether building is landmarked'),
    C.sprinkler, C.sprinklerAuto, C.grossPlanned,
  ]),
  pset('Pset_ManufacturerTypeInformation', 'Manufacturer type information applicable to all elements', [...ALL_BUILDING_ELEMENTS], [
    prop('GlobalTradeItemNumber', Id, 'Global Trade Item Number (GTIN)'),
    prop('ArticleNumber', Id, 'Article number from manufacturer'),
    prop('ModelReference', Lbl, 'Model reference designation'),
    prop('ModelLabel', Lbl, 'Model label'),
    prop('Manufacturer', Lbl, 'Manufacturer name'),
    prop('ProductionYear', Int, 'Year of production'),
  ]),
  pset('Pset_ManufacturerOccurrence', 'Manufacturer occurrence information applicable to all elements', [...ALL_BUILDING_ELEMENTS], [
    prop('AcquisitionDate', Lbl, 'Date of acquisition'),
    prop('BarCode', Id, 'Bar code identifier'),
    prop('SerialNumber', Id, 'Serial number'),
    prop('BatchReference', Id, 'Batch reference'),
    prop('AssemblyPlace', Lbl, 'Where assembled (Factory/Site)'),
  ]),
  pset('Pset_Condition', 'Condition assessment applicable to all elements', [...ALL_BUILDING_ELEMENTS], [
    prop('AssessmentDate', Lbl, 'Date of condition assessment'),
    prop('AssessmentCondition', Lbl, 'Assessed condition rating'),
    prop('AssessmentDescription', Lbl, 'Description of condition'),
  ]),
  pset('Pset_Warranty', 'Warranty information applicable to all elements', [...ALL_BUILDING_ELEMENTS], [
    prop('WarrantyIdentifier', Id, 'Warranty identifier'),
    prop('WarrantyStartDate', Lbl, 'Warranty start date'),
    prop('WarrantyEndDate', Lbl, 'Warranty end date'),
    prop('WarrantyPeriod', Real, 'Warranty duration (years)'),
    prop('WarrantyContent', Lbl, 'Description of warranty coverage'),
    prop('PointOfContact', Lbl, 'Warranty contact point'),
  ]),
  commonPset('Pset_CurtainWallCommon', 'IfcCurtainWall', [C.ref, C.status, C.external, C.fireRating, C.acoustic, C.uValue]),
  pset('Pset_BuildingElementProxyCommon', 'Properties common to the definition of IfcBuildingElementProxy', ['IfcBuildingElementProxy'], [
    C.ref, C.status, C.external, C.loadBearing, C.fireRating,
  ]),
  commonPset('Pset_FootingCommon', 'IfcFooting', [C.ref, C.status, C.loadBearing, C.fireRating]),
  pset('Pset_FurnitureTypeCommon', 'Properties for furnishing elements', ['IfcFurnishingElement'], [
    C.ref, C.status,
    prop('NominalLength', Real, 'Nominal length (mm)'),
    prop('NominalWidth', Real, 'Nominal width (mm)'),
    prop('NominalHeight', Real, 'Nominal height (mm)'),
    prop('MainColour', Lbl, 'Main colour'),
    prop('Style', Lbl, 'Style designation'),
  ]),
  pset('Pset_DistributionElementCommon', 'Properties common to distribution elements', ['IfcDistributionElement', 'IfcFlowTerminal', 'IfcFlowSegment'], [
    C.ref, C.status,
  ]),
];

export interface ClassificationSystemDef {
  name: string;
  description: string;
  editionDate?: string;
}

export const CLASSIFICATION_SYSTEMS: ClassificationSystemDef[] = [
  { name: 'Uniclass 2015', description: 'UK standard classification system for the construction industry' },
  { name: 'OmniClass', description: 'North American classification system for the construction industry' },
  { name: 'MasterFormat', description: 'CSI/CSC specification numbering system' },
  { name: 'UniFormat', description: 'CSI/CSC uniform classification for building elements' },
  { name: 'ICS', description: 'International Classification for Standards' },
  { name: 'CCS', description: 'Cuneco Classification System (Denmark)' },
  { name: 'SfB', description: 'SfB classification system' },
  { name: 'ETIM', description: 'European Technical Information Model' },
  { name: 'CoClass', description: 'Swedish classification system for the built environment' },
  { name: 'NS 3451', description: 'Norwegian building parts table' },
  { name: 'NL/SfB', description: 'Dutch classification system' },
  { name: 'Custom', description: 'Custom classification system' },
];

/** Build an uppercase -> PascalCase normalizer from known IFC type definitions. */
export function createIfcTypeNormalizer(definitions: ReadonlyArray<{ applicableTypes: readonly string[] }>): (type: string) => string {
  const knownTypes = new Map<string, string>();
  for (const def of definitions) {
    for (const t of def.applicableTypes) knownTypes.set(t.toUpperCase(), t);
  }
  return (type: string): string => {
    if (type.startsWith('Ifc')) return type;
    const upper = type.toUpperCase();
    if (!upper.startsWith('IFC')) return type;
    const known = knownTypes.get(upper);
    if (known) return known;
    const rest = type.slice(3).toLowerCase();
    return 'Ifc' + rest.charAt(0).toUpperCase() + rest.slice(1);
  };
}

const normalizeTypeName = createIfcTypeNormalizer(PSET_DEFINITIONS);

/**
 * Get all valid property set definitions for a given IFC entity type.
 * Optionally filters by schema version (IFC2X3, IFC4, IFC4X3).
 * Includes type-specific Psets and generic ones applicable to all building elements.
 */
export function getPsetDefinitionsForType(entityType: string, schemaVersion?: string): PsetDefinition[] {
  const normalized = normalizeTypeName(entityType);
  return PSET_DEFINITIONS.filter(def =>
    def.applicableTypes.includes(normalized) &&
    (!schemaVersion || !def.schemas || def.schemas.includes(schemaVersion as 'IFC2X3' | 'IFC4' | 'IFC4X3')),
  );
}

/** Get a specific property set definition by name. */
export function getPsetDefinition(psetName: string): PsetDefinition | undefined {
  return PSET_DEFINITIONS.find(def => def.name === psetName);
}

/** Get all known property set definitions. */
export function getAllPsetDefinitions(): PsetDefinition[] {
  return PSET_DEFINITIONS;
}

/** Check if a property set name is a known IFC4 standard property set. */
export function isStandardPset(psetName: string): boolean {
  return PSET_DEFINITIONS.some(def => def.name === psetName);
}

/** Get the property definitions for a specific property set. */
export function getPropertiesForPset(psetName: string): PsetPropertyDef[] {
  return getPsetDefinition(psetName)?.properties ?? [];
}
