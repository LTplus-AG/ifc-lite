/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IfcTypeEnum } from '@ifc-lite/data';
import type { LevelStorey } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import { getIfcLengthUnitScale } from '../lib/geo/effective-georef.js';
import { resolveProductOriginMeters, resolveProductPlacementMeters } from '../lib/geo/product-origin.js';

/** What the level markers read off the model. */
export type LevelSource = Pick<IfcDataStore, 'spatialHierarchy' | 'entities' | 'getEntity'> &
  Partial<Pick<IfcDataStore, 'entityIndex' | 'source' | 'lengthUnitScale'>>;

function storeyIdsWithoutHierarchy(source: LevelSource): readonly number[] {
  const fromIndex = source.entityIndex?.byType?.get('IFCBUILDINGSTOREY');
  if (fromIndex && fromIndex.length > 0) return fromIndex;
  if (typeof source.entities?.getByType === 'function') {
    return source.entities.getByType(IfcTypeEnum.IfcBuildingStorey);
  }
  return [];
}

function storeyName(source: LevelSource, storeyId: number, attributes?: unknown[]): string {
  const fromTable = typeof source.entities?.getName === 'function' ? source.entities.getName(storeyId) : '';
  if (fromTable) return fromTable;
  const rawName = typeof attributes?.[2] === 'string' && attributes[2] ? attributes[2] : '';
  if (rawName) return rawName;
  const rawLongName = typeof attributes?.[7] === 'string' && attributes[7] ? attributes[7] : '';
  return rawLongName || `#${storeyId}`;
}

/**
 * Each storey's label elevation and drawing height. The label takes
 * `spatialHierarchy.storeyElevations` when populated, or falls back to each
 * `IfcBuildingStorey`'s `Elevation` attribute / local placement Z (for
 * cache-reopened models where `spatialHierarchy` is absent or rebuilt without
 * source attributes), in metres with `lengthUnitScale` applied (model-relative:
 * it leaves out the building and site placement Z). The line height takes the
 * storey's world Z through its whole placement chain, then the render frame:
 * the section's Y is `world Z - shift + displacement`, the same frame the
 * profile extraction puts its transforms in. A storey whose placement chain
 * does not resolve is left out rather than drawn at a guess.
 */
export function levelStoreys(source: LevelSource, shiftY: number, displacementY = 0): LevelStorey[] {
  const out: LevelStorey[] = [];
  if (typeof source.getEntity !== 'function') return out;
  const fromHierarchy = source.spatialHierarchy?.storeyElevations;
  if (fromHierarchy && fromHierarchy.size > 0) {
    for (const [storeyId, elevation] of fromHierarchy) {
      const origin = resolveProductOriginMeters(source as IfcDataStore, storeyId);
      if (!origin || !Number.isFinite(origin.z)) continue;
      out.push({ name: storeyName(source, storeyId), elevation, y: origin.z - shiftY + displacementY });
    }
    return out;
  }
  const unitScale = getIfcLengthUnitScale(source as IfcDataStore);
  for (const storeyId of storeyIdsWithoutHierarchy(source)) {
    const placement = resolveProductPlacementMeters(source as IfcDataStore, storeyId);
    if (!placement || !Number.isFinite(placement.origin.z)) continue;
    const entity = source.getEntity(storeyId);
    const rawElevation = entity?.attributes?.[9];
    const elevation = typeof rawElevation === 'number' && Number.isFinite(rawElevation)
      ? rawElevation * unitScale
      : placement.localZ;
    if (!Number.isFinite(elevation)) continue;
    out.push({
      name: storeyName(source, storeyId, entity?.attributes),
      elevation,
      y: placement.origin.z - shiftY + displacementY,
    });
  }
  return out;
}
