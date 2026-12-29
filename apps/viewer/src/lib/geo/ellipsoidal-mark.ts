/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';

/**
 * Put the mark that a model's heights are ellipsoidal on `modelId`, which was loaded again or replaces
 * `previousId`. The mark goes with the model it was set on (`cesiumSlice.teardown.ts`), and without it the
 * reloaded model would shift by the geoid height (#14679). `marked`: the marks as they were before.
 */
export function carryEllipsoidalMark(marked: ReadonlySet<string>, modelId: string, previousId = modelId): void {
  const { cesiumSourceModelId: shown, cesiumEllipsoidalModelIds } = useViewerStore.getState();
  if (!marked.has(previousId) || cesiumEllipsoidalModelIds.has(modelId)) return;
  useViewerStore.setState((state) => ({
    cesiumEllipsoidalModelIds: new Set([...state.cesiumEllipsoidalModelIds, modelId]),
    ...(shown === modelId ? { cesiumHeightsAreEllipsoidal: true, cesiumTerrainSaveHeight: null } : {}),
  }));
  // The replacement of the model shown takes its place at once, so that the correction is never off in between.
  if (shown === previousId) useViewerStore.getState().setCesiumSourceModelId(modelId);
}
