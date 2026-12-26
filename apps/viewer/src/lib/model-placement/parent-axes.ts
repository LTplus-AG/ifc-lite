/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { walkPlacementChain } from '@ifc-lite/data';
import type { ViewerState } from '@/store/index.js';
// Not through `placement-core`: the store reads placements at the start, and the edits there bring half of `create` along.
import { readPlacementAttributes } from '../../../../../packages/create/src/in-store/edit/placement-read.js';
import { asExpressIdRef } from '../../../../../packages/create/src/in-store/edit/placement-reference.js';
import { axis3d } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import { resolveHungDisplayFrame } from '@/store/slices/mutation-placement-frame.js';
import type { Move } from './displayed-move.js';

/**
 * A move as the file stores it (IFC, Z-up), in the axes of the model as the
 * renderer has them (Y-up).
 *
 * An element's position is written along the axes of its parent placement:
 * storey, building, site or host. Each of them may be turned or tilted. Only
 * directions matter for a move, so the origins are left out. A placement that
 * cannot be read turns nothing, as before.
 */
export function moveInModelAxes(
  state: Partial<Pick<ViewerState, 'models' | 'mutationViews'>>, modelId: string, expressId: number, move: Move,
  displayAxes = false,
): [number, number, number] {
  const store = state.models?.get(modelId)?.ifcDataStore, view = state.mutationViews?.get(modelId);
  let [x, y, z] = move;
  if (store && view) {
    const read = (id: number) => readPlacementAttributes(store, view, view, id);
    const entity = (id: number) => {
      const attributes = read(id), type = view.getNewEntity(id)?.type ?? store.getEntity(id)?.type;
      return attributes && type ? { type, attributes } : null;
    };
    const hung = displayAxes ? resolveHungDisplayFrame(store, view, view, expressId) : null;
    const own = asExpressIdRef(read(expressId)?.[5]);
    const chain = hung
      ? (hung.origParentLp === null ? [] : walkPlacementChain(hung.origParentLp, (id) => asExpressIdRef(read(id)?.[0])).ids)
      : (own === null ? [] : walkPlacementChain(own, (id) => asExpressIdRef(read(id)?.[0])).ids.slice(1));
    for (const parent of chain) { // from the nearest one outwards
      const axes = axis3d({ entity }, read(parent)?.[1]);
      if (axes) [x, y, z] = [0, 1, 2].map((i) => axes.x[i] * x + axes.y[i] * y + axes.z[i] * z);
    }
  }
  return [x, z, -y];
}
