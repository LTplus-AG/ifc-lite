/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { BimContext } from '../context.js';

export type ModelStatsBim = Pick<BimContext, 'query' | 'storeys' | 'properties' | 'quantities' | 'materials' | 'related'>;
import {
  aggregateWalls,
  computeWindowWallRatio,
  computeMaterialSummary,
  computeValidation,
  filterBuildingElements,
  computeStoreyNames,
  computeBuildingName,
  sumQuantity,
  withSiQuantities,
  createProjectUnitsResolver,
  createSourceUnitTracker,
  createUnresolvedUnitCounter,
} from './stats-aggregation.js';

export type QuantitySourceUnits = Partial<
  Record<'totalWallArea' | 'exteriorWallArea' | 'totalFloorArea' | 'grossFloorArea' | 'totalWindowArea' | 'totalVolume', string[]>
>;

/**
 * Compute the CLI's model KPIs over the selected headless model. Every area is
 * in m² and every volume in m³ whatever units the file is written in (a
 * quantity's own `Unit` first, else its owning project's). When a total
 * converts any non-SI quantity, `quantities.sourceUnits` records its
 * contributing source units. A quantity read by a total whose own `Unit`
 * cannot be read has no known scale: it is left out of every total and counted
 * in `validation.unresolvedQuantityUnits`.
 */
export function computeModelStats(rawBim: ModelStatsBim, store: IfcDataStore, entityCount = store.entityCount) {
  const unresolved = createUnresolvedUnitCounter();
  const bim = withSiQuantities(rawBim, createProjectUnitsResolver(rawBim, store));
  // Basic model info
  const schema = store.schemaVersion;

  // Storeys
  const storeys = bim.storeys();
  const storeyNames = computeStoreyNames(storeys);

  // Building name
  const buildings = bim.query().byType('IfcBuilding').toArray();
  const buildingName = computeBuildingName(buildings);

  // Element counts by type
  const ELEMENT_TYPES = [
    'IfcWall', 'IfcSlab', 'IfcDoor', 'IfcWindow', 'IfcColumn', 'IfcBeam',
    'IfcRoof', 'IfcStair', 'IfcRailing', 'IfcSpace', 'IfcMember', 'IfcPlate',
    'IfcCovering', 'IfcFooting', 'IfcPile', 'IfcCurtainWall', 'IfcFurnishingElement',
    'IfcRamp',
  ];
  const elementCounts: Record<string, number> = {};
  let totalElements = 0;
  for (const t of ELEMENT_TYPES) {
    const count = bim.query().byType(t).count();
    if (count > 0) {
      elementCounts[t] = count;
      totalElements += count;
    }
  }

  // Quantity aggregations
  const walls = bim.query().byType('IfcWall').toArray();
  const slabs = bim.query().byType('IfcSlab').toArray();
  const windows = bim.query().byType('IfcWindow').toArray();

  const wallAreaUnits = createSourceUnitTracker();
  const exteriorWallAreaUnits = createSourceUnitTracker();
  const floorAreaUnits = createSourceUnitTracker();
  const windowAreaUnits = createSourceUnitTracker();
  const storeyGfaUnits = createSourceUnitTracker();
  const volumeUnits = createSourceUnitTracker();

  const { totalWallArea, exteriorWallArea, totalWallVolume } = aggregateWalls(bim, walls, unresolved.record, {
    totalWallArea: wallAreaUnits,
    exteriorWallArea: exteriorWallAreaUnits,
    totalWallVolume: volumeUnits,
  });

  const totalFloorArea = sumQuantity(bim, slabs.map((s) => s.ref), ['GrossArea', 'NetArea'], unresolved.record, floorAreaUnits);
  const totalSlabVolume = sumQuantity(bim, slabs.map((s) => s.ref), ['GrossVolume', 'NetVolume'], unresolved.record, volumeUnits);

  const totalWindowArea = sumQuantity(bim, windows.map((w) => w.ref), ['Area'], unresolved.record, windowAreaUnits);

  // WWR uses exterior wall area if available, falls back to total wall area
  const windowWallRatio = computeWindowWallRatio(totalWindowArea, exteriorWallArea, totalWallArea);

  // GFA: sum GrossFloorArea from IfcBuildingStorey quantities, fallback to slab area
  const storeyGfa = sumQuantity(bim, storeys.map((s) => s.ref), ['GrossFloorArea'], unresolved.record, storeyGfaUnits);
  const grossFloorArea = storeyGfa === 0 ? totalFloorArea : storeyGfa;

  // Total volume across all elements
  let totalVolume = totalWallVolume + totalSlabVolume;
  const volTypes = ['IfcColumn', 'IfcBeam', 'IfcRoof', 'IfcStair', 'IfcFooting'];
  for (const t of volTypes) {
    const refs = bim.query().byType(t).toArray().map((e) => e.ref);
    totalVolume += sumQuantity(bim, refs, ['GrossVolume', 'NetVolume'], unresolved.record, volumeUnits);
  }

  const sourceUnits: QuantitySourceUnits = {};
  const setUnits = (key: keyof QuantitySourceUnits, units: string[] | undefined) => {
    if (units && units.length > 0) sourceUnits[key] = units;
  };
  setUnits('totalWallArea', wallAreaUnits.units());
  setUnits('exteriorWallArea', exteriorWallAreaUnits.units());
  setUnits('totalFloorArea', floorAreaUnits.units());
  setUnits('grossFloorArea', storeyGfa === 0 ? floorAreaUnits.units() : storeyGfaUnits.units());
  setUnits('totalWindowArea', windowAreaUnits.units());
  setUnits('totalVolume', volumeUnits.units());

  // Material summary with volumes
  const allBuildingElements = filterBuildingElements(bim.query().toArray());
  const materialSummary = computeMaterialSummary(bim, allBuildingElements, round, unresolved.record);

  // Validation checks
  const { duplicateGlobalIds, unnamedElements } = computeValidation(allBuildingElements);

  return {
    building: buildingName,
    schema,
    entityCount,
    storeys: storeyNames,
    storeyCount: storeys.length,
    elements: elementCounts,
    totalElements,
    quantities: {
      totalWallArea: round(totalWallArea),
      exteriorWallArea: round(exteriorWallArea),
      totalFloorArea: round(totalFloorArea),
      grossFloorArea: round(grossFloorArea),
      totalWindowArea: round(totalWindowArea),
      windowWallRatio: round(windowWallRatio),
      totalVolume: round(totalVolume),
      ...(Object.keys(sourceUnits).length > 0 ? { sourceUnits } : {}),
    },
    materials: materialSummary,
    validation: {
      duplicateGlobalIds,
      unnamedElements,
      // Computed last: every quantity read above has been seen by now.
      unresolvedQuantityUnits: unresolved.count(),
    },
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
