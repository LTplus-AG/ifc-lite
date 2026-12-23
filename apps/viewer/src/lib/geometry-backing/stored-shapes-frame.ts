/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { isZeroRotation } from '@/lib/model-placement/rotation';
import { placementFor } from '@/lib/model-placement/state';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel, ViewerState } from '@/store';

/**
 * What a move to a shared frame (the total offset) or an alignment to another model (the original bounds) rewrites.
 * Not `shiftedBounds`: an edit while the model is turned measures them again from the meshes in memory alone.
 */
const frameOf = (info: CoordinateInfo) => JSON.stringify([totalYupOffset(info), info.originalBounds]);

/**
 * Whether a reopened model was turned, or moved to a shared frame, after its copy was stored. Both rewrite
 * the meshes in memory, and the stored ones do not follow, so nothing may be computed from their positions.
 * #14787 makes them follow; this file and its callers go away with it.
 */
export function storedShapesDisplaced(
  state: Pick<ViewerState, 'modelPlacement'>, model: Pick<FederatedModel, 'id' | 'ifcDataStore' | 'geometryResult'>,
): boolean {
  const backing = model.ifcDataStore ? getOpfsAnalysisBacking(model.ifcDataStore) : undefined;
  if (!backing || backing.flatEvidence[Symbol.iterator]().next().done) return false; // no copy, or only occurrences, which the scene moves
  if (!isZeroRotation(placementFor(state.modelPlacement, model.id).rotation)) return true;
  const stored = backing.coordinateInfo, now = model.geometryResult?.coordinateInfo;
  return Boolean(stored && now && stored !== now && frameOf(stored) !== frameOf(now));
}
