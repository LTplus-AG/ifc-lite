/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractProjectUnits, resolveOwningIfcProjectId, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import type { BimContext } from '../context.js';
import {
  aggregateWalls,
  computeWindowWallRatio,
  computeGrossFloorArea,
  computeMaterialSummary,
  computeValidation,
  filterBuildingElements,
  computeStoreyNames,
  computeBuildingName,
  sumQuantity,
  withSiQuantities,
  createUnresolvedUnitCounter,
} from './stats-aggregation.js';

function createProjectUnitsResolver(store: IfcDataStore): (ref: unknown) => ProjectUnits {
  const defaultUnits = extractProjectUnits(store.source, store.entityIndex);
  // @raw-entity-enumeration-ok source IfcProject ids determine whether per-entity owning-project unit resolution is needed
  const projectIds = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (projectIds.length <= 1) return () => defaultUnits;

  const byProject = new Map<number, ProjectUnits>();
  if (projectIds[0] !== undefined) byProject.set(projectIds[0], defaultUnits);

  return (ref: unknown): ProjectUnits => {
    const expressId =
      typeof ref === 'object' && ref !== null && 'expressId' in ref && typeof (ref as { expressId: unknown }).expressId === 'number'
        ? (ref as { expressId: number }).expressId
        : undefined;
    if (expressId === undefined) return defaultUnits;
    const ownerId = resolveOwningIfcProjectId(store.entityIndex, store.relationships, expressId);
    if (ownerId === undefined) return defaultUnits;
    let units = byProject.get(ownerId);
    if (!units) {
      units = extractProjectUnits(store.source, store.entityIndex, ownerId);
      byProject.set(ownerId, units);
    }
    return units;
  };
}

/**
 * Compute the CLI's model KPIs over the selected headless model. Every area is
 * in m² and every volume in m³ whatever units the file is written in (a
 * quantity's own `Unit` first, else its owning project's). A quantity whose
 * own `Unit` cannot be read has no known scale: it is left out of every total
 * and counted in `validation.unresolvedQuantityUnits`.
 */
export function computeModelStats(rawBim: BimContext, store: IfcDataStore, entityCount = store.entityCount) {
  const unresolved = createUnresolvedUnitCounter();
  const bim = withSiQuantities(rawBim, createProjectUnitsResolver(store));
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

  const { totalWallArea, exteriorWallArea, totalWallVolume } = aggregateWalls(bim, walls, unresolved.record);

  const totalFloorArea = sumQuantity(bim, slabs.map((s) => s.ref), ['GrossArea', 'NetArea'], unresolved.record);
  const totalSlabVolume = sumQuantity(bim, slabs.map((s) => s.ref), ['GrossVolume', 'NetVolume'], unresolved.record);

  const totalWindowArea = sumQuantity(bim, windows.map((w) => w.ref), ['Area'], unresolved.record);

  // WWR uses exterior wall area if available, falls back to total wall area
  const windowWallRatio = computeWindowWallRatio(totalWindowArea, exteriorWallArea, totalWallArea);

  // GFA: sum GrossFloorArea from IfcBuildingStorey quantities, fallback to slab area
  const grossFloorArea = computeGrossFloorArea(bim, storeys, totalFloorArea, unresolved.record);

  // Total volume across all elements
  let totalVolume = totalWallVolume + totalSlabVolume;
  const volTypes = ['IfcColumn', 'IfcBeam', 'IfcRoof', 'IfcStair', 'IfcFooting'];
  for (const t of volTypes) {
    const refs = bim.query().byType(t).toArray().map((e) => e.ref);
    totalVolume += sumQuantity(bim, refs, ['GrossVolume', 'NetVolume'], unresolved.record);
  }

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
