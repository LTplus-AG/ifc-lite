/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `cesiumSlice`'s contribution to the store teardown registry (`store/teardown.ts`).
 *
 * SEPARATE FILE, not the bottom of `cesiumSlice.ts`, for one reason: that file
 * is 371 lines and the module-size ratchet (`scripts/check-module-size.mjs`,
 * limit 400, no allowlist row) leaves 29 lines of headroom — less than this
 * costs with its comments intact, and dropping the comments to fit is the one
 * thing the migration rules forbid. Splitting at the teardown seam beats
 * raising a budget; the seam is the one this refactor exists to create.
 *
 * Almost everything here is session-reset only: `removeModel`, `clearAllModels`
 * and the resync purge leave the Cesium overlay as it is. The exception is the
 * mark that a model's heights are ellipsoidal, which goes with its model: a new
 * model under the same id would otherwise get the geoid correction too (#14679).
 *
 * `resetCesiumPlacementDraft()` clears two fields and stays as
 * it is: it is a user-facing "cancel the placement edit", not a teardown, and
 * folding it in would tie a UI action to a scope arm that will grow fields it
 * has no business clearing.
 */

import { DEFAULT_GROUND_OPACITY } from '@/lib/geo/ground-xray';
import { defineSliceTeardown, type TeardownState } from '../teardown.js';

/** The model shown is gone, and a height that includes its geoid step with it. */
const shownUnmarked = (state: TeardownState) => (state.cesiumHeightsAreEllipsoidal
  ? { cesiumHeightsAreEllipsoidal: false, cesiumTerrainSaveHeight: null } : {});

export const cesiumTeardown = defineSliceTeardown(
  'cesiumSlice',
  [
    'cesiumAvailable',
    'cesiumEnabled',
    'groundXrayEnabled',
    'groundOpacity',
    'cesiumTerrainHeight',
    'cesiumTerrainSource',
    'cesiumTerrainSaveHeight',
    'cesiumSourceModelId',
    'cesiumHeightsAreEllipsoidal',
    'cesiumEllipsoidalModelIds',
    'cesiumTerrainClipY',
    'cesiumGlbLoaded',
    'cesiumPlacementEditMode',
    'cesiumPlacementDraftModelId',
    'cesiumPlacementDraft',
  ],
  {
    'session-reset': () => ({
      cesiumAvailable: false,
      cesiumEnabled: false,
      groundXrayEnabled: false,
      groundOpacity: DEFAULT_GROUND_OPACITY,
      cesiumTerrainHeight: null,
      cesiumTerrainSource: null,
      // The snap target is model-specific terrain state; drop it with the
      // sampled height so a new file can't reuse the old target (#1456).
      cesiumTerrainSaveHeight: null,
      cesiumSourceModelId: null,
      // A new file is orthometric by default — re-arm the geoid correction
      // so a previous file's "heights are ellipsoidal" opt-out doesn't carry
      // over (#1355).
      cesiumHeightsAreEllipsoidal: false,
      cesiumEllipsoidalModelIds: new Set(),
      cesiumTerrainClipY: null,
      cesiumGlbLoaded: false,
      cesiumPlacementEditMode: false,
      cesiumPlacementDraftModelId: null,
      cesiumPlacementDraft: null,
    }),
    'model-removed': ({ modelId }, state) => ({
      ...(state.cesiumEllipsoidalModelIds?.has(modelId)
        ? { cesiumEllipsoidalModelIds: new Set([...state.cesiumEllipsoidalModelIds].filter((id) => id !== modelId)) } : {}),
      ...(state.cesiumSourceModelId === modelId ? shownUnmarked(state) : {}),
    }),
    'all-models-cleared': (_scope, state) => ({
      ...(state.cesiumEllipsoidalModelIds?.size ? { cesiumEllipsoidalModelIds: new Set<string>() } : {}),
      ...shownUnmarked(state),
    }),
  },
);
