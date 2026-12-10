/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 Quantity Set Definitions (Qto_)
 *
 * Maps IFC entity types to their standard base quantities
 * according to the IFC4 standard (ISO 16739-1:2018).
 *
 * Used by the quantity editor to validate and suggest additions.
 */

import { QuantityType } from '@ifc-lite/data';
import { createIfcTypeNormalizer } from './ifc4-pset-definitions';

export interface QtoQuantityDef {
  name: string;
  type: QuantityType;
  description: string;
  unit: string;
}

export interface QtoDefinition {
  name: string;
  description: string;
  applicableTypes: string[];
  quantities: QtoQuantityDef[];
}

const QUANTITY_UNITS: Record<QuantityType, string> = {
  [QuantityType.Length]: 'm',
  [QuantityType.Area]: 'm²',
  [QuantityType.Volume]: 'm³',
  [QuantityType.Weight]: 'kg',
  [QuantityType.Count]: '',
  [QuantityType.Time]: 's',
  [QuantityType.Number]: '',
};

const { Length: Len, Area, Volume: Vol, Weight: Wt } = QuantityType;
const qty = (name: string, type: QuantityType, description: string): QtoQuantityDef => ({
  name, type, description, unit: QUANTITY_UNITS[type] ?? '',
});
const qto = (name: string, description: string, applicableTypes: string[], quantities: QtoQuantityDef[]): QtoDefinition => ({
  name, description, applicableTypes, quantities,
});

const Q = {
  grossArea: qty('GrossArea', Area, 'Gross area'),
  netArea: qty('NetArea', Area, 'Net area'),
  grossAreaIncl: qty('GrossArea', Area, 'Gross area including openings'),
  netAreaExcl: qty('NetArea', Area, 'Net area excluding openings'),
  grossVol: qty('GrossVolume', Vol, 'Gross volume'),
  netVol: qty('NetVolume', Vol, 'Net volume'),
  grossVolIncl: qty('GrossVolume', Vol, 'Gross volume including openings'),
  netVolExcl: qty('NetVolume', Vol, 'Net volume excluding openings'),
  grossWt: qty('GrossWeight', Wt, 'Gross weight'),
  netWt: qty('NetWeight', Wt, 'Net weight'),
  grossFloorArea: qty('GrossFloorArea', Area, 'Gross floor area'),
  netFloorArea: qty('NetFloorArea', Area, 'Net floor area'),
  overallWidth: qty('Width', Len, 'Overall width'),
  overallHeight: qty('Height', Len, 'Overall height'),
  crossSection: qty('CrossSectionArea', Area, 'Cross section area'),
  outerSurface: qty('OuterSurfaceArea', Area, 'Outer surface area'),
};

const QTO_DEFINITIONS: QtoDefinition[] = [
  qto('Qto_WallBaseQuantities', 'Base quantities for walls', ['IfcWall', 'IfcWallStandardCase', 'IfcCurtainWall'], [
    qty('Length', Len, 'Length along the wall path'),
    qty('Width', Len, 'Wall thickness'),
    qty('Height', Len, 'Wall height'),
    qty('GrossFootprintArea', Area, 'Gross footprint area including openings'),
    qty('NetFootprintArea', Area, 'Net footprint area excluding openings'),
    qty('GrossSideArea', Area, 'Gross side area including openings'),
    qty('NetSideArea', Area, 'Net side area excluding openings'),
    Q.grossVolIncl, Q.netVolExcl, Q.grossWt, Q.netWt,
  ]),
  qto('Qto_SlabBaseQuantities', 'Base quantities for slabs', ['IfcSlab'], [
    qty('Width', Len, 'Slab thickness'),
    qty('Perimeter', Len, 'Slab perimeter'),
    Q.grossAreaIncl, Q.netAreaExcl, Q.grossVolIncl, Q.netVolExcl, Q.grossWt, Q.netWt,
  ]),
  qto('Qto_DoorBaseQuantities', 'Base quantities for doors', ['IfcDoor'], [
    Q.overallWidth, Q.overallHeight,
    qty('Perimeter', Len, 'Perimeter of door opening'),
    qty('Area', Area, 'Total area of door opening'),
  ]),
  qto('Qto_WindowBaseQuantities', 'Base quantities for windows', ['IfcWindow'], [
    Q.overallWidth, Q.overallHeight,
    qty('Perimeter', Len, 'Perimeter of window opening'),
    qty('Area', Area, 'Total area of window opening'),
  ]),
  qto('Qto_ColumnBaseQuantities', 'Base quantities for columns', ['IfcColumn'], [
    qty('Length', Len, 'Column length (typically height)'),
    Q.crossSection, Q.outerSurface, Q.grossVol, Q.netVol, Q.grossWt, Q.netWt,
  ]),
  qto('Qto_BeamBaseQuantities', 'Base quantities for beams', ['IfcBeam'], [
    qty('Length', Len, 'Beam length'),
    Q.crossSection, Q.outerSurface, Q.grossVol, Q.netVol, Q.grossWt, Q.netWt,
  ]),
  qto('Qto_StairFlightBaseQuantities', 'Base quantities for stair flights', ['IfcStair'], [
    qty('Length', Len, 'Stair flight length'), Q.grossVol, Q.netVol,
  ]),
  qto('Qto_RampFlightBaseQuantities', 'Base quantities for ramp flights', ['IfcRamp'], [
    qty('Length', Len, 'Ramp flight length'),
    qty('Width', Len, 'Ramp width'),
    Q.grossArea, Q.netArea, Q.grossVol, Q.netVol,
  ]),
  qto('Qto_RoofBaseQuantities', 'Base quantities for roofs', ['IfcRoof'], [
    qty('GrossArea', Area, 'Total gross area of the roof'),
    Q.netAreaExcl,
    qty('ProjectedArea', Area, 'Projected horizontal area'),
  ]),
  qto('Qto_CoveringBaseQuantities', 'Base quantities for coverings', ['IfcCovering'], [
    qty('Width', Len, 'Covering thickness'), Q.grossArea, Q.netArea,
  ]),
  qto('Qto_SpaceBaseQuantities', 'Base quantities for spaces', ['IfcSpace'], [
    qty('Height', Len, 'Net height of the space'),
    qty('FinishCeilingHeight', Len, 'Height from floor to ceiling finish'),
    qty('FinishFloorHeight', Len, 'Floor finish height'),
    qty('GrossPerimeter', Len, 'Gross floor perimeter'),
    qty('NetPerimeter', Len, 'Net floor perimeter'),
    Q.grossFloorArea, Q.netFloorArea,
    qty('GrossWallArea', Area, 'Gross wall area'),
    qty('NetWallArea', Area, 'Net wall area'),
    qty('GrossCeilingArea', Area, 'Gross ceiling area'),
    qty('NetCeilingArea', Area, 'Net ceiling area'),
    Q.grossVol, Q.netVol,
  ]),
  qto('Qto_BuildingStoreyBaseQuantities', 'Base quantities for building storeys', ['IfcBuildingStorey'], [
    qty('GrossHeight', Len, 'Gross height (floor-to-floor)'),
    qty('NetHeight', Len, 'Net height (floor-to-ceiling)'),
    Q.grossFloorArea, Q.netFloorArea, Q.grossVol, Q.netVol,
  ]),
  qto('Qto_RailingBaseQuantities', 'Base quantities for railings', ['IfcRailing'], [
    qty('Length', Len, 'Railing length'),
  ]),
];

const normalizeTypeName = createIfcTypeNormalizer(QTO_DEFINITIONS);

/** Get all valid quantity set definitions for a given IFC entity type. */
export function getQtoDefinitionsForType(entityType: string): QtoDefinition[] {
  const normalized = normalizeTypeName(entityType);
  return QTO_DEFINITIONS.filter(def => def.applicableTypes.includes(normalized));
}

/** Get a specific quantity set definition by name. */
export function getQtoDefinition(qtoName: string): QtoDefinition | undefined {
  return QTO_DEFINITIONS.find(def => def.name === qtoName);
}

/** Get the quantity definitions for a specific quantity set. */
export function getQuantitiesForQto(qtoName: string): QtoQuantityDef[] {
  return getQtoDefinition(qtoName)?.quantities ?? [];
}

/** Get the display unit suffix for a quantity type. */
export function getQuantityUnit(type: QuantityType): string {
  return QUANTITY_UNITS[type] ?? '';
}
