/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LevelStorey } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolveProductOriginMeters } from '../lib/geo/product-origin.js';

/** What the level markers read off the model. */
export type LevelSource = Pick<IfcDataStore, 'spatialHierarchy' | 'entities' | 'getEntity'>;

/**
 * Each storey's label elevation and drawing height. The label takes
 * `spatialHierarchy.storeyElevations` (metres, `lengthUnitScale` applied,
 * model-relative: it leaves out the building and site placement Z). The line
 * height takes the storey's world Z through its whole placement chain, then
 * the render frame: the section's Y is `world Z - shift + displacement`, the
 * same frame the profile extraction puts its transforms in. A storey whose
 * placement chain does not resolve is left out rather than drawn at a guess.
 */
export function levelStoreys(source: LevelSource, shiftY: number, displacementY = 0): LevelStorey[] {
  const out: LevelStorey[] = [];
  if (typeof source.getEntity !== 'function') return out;
  for (const [storeyId, elevation] of source.spatialHierarchy?.storeyElevations ?? []) {
    const origin = resolveProductOriginMeters(source as IfcDataStore, storeyId);
    if (!origin || !Number.isFinite(origin.z)) continue;
    const name = source.entities.getName(storeyId) || `#${storeyId}`;
    out.push({ name, elevation, y: origin.z - shiftY + displacementY });
  }
  return out;
}
