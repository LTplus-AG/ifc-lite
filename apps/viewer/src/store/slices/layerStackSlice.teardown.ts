/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The layer-stack slice's contribution to viewer-state teardown (#4309).
 *
 * A sibling module rather than a block at the bottom of `layerStackSlice.ts`
 * to match the group convention `store/teardown.ts` documents (sibling file
 * once a slice plus its contribution would grow past the ~400-line ratchet).
 *
 * `layerStack` / `layerStackPathToId` / `layerStackDiff` / `layerDiffBusy`
 * hold the IFCX composition behind the Layers panel — each entry keeps the
 * FULL PARSED layer document (`LayerStackEntry.file`), and
 * `layerStackPathToId` is the panel's own doc comment's "3D selection
 * bridge": a `path -> expressId` map into that composition. None of it had a
 * teardown entry before this file. `loadFile`'s composed-IFCX branch is the
 * only production caller of `setLayerStack` (a primary load, which resets and
 * clears all models first, or a stack loaded again in its place beside other
 * models, `ifcxStackSwap.ts`), so a *fresh* federated load always lands correct
 * — the gap is everything else that can leave a *populated* stack behind:
 *
 *   - `modelSlice.removeModel`, called directly from `LayersPanel.tsx` /
 *     the Models panel, when the removed model is THIS composition. The
 *     composition is one model (#12217) and `setLayerStack` records its id
 *     as `layerStackModelId`, so a stale stack is detected by
 *     `layerStackModelId === scope.modelId`, not by `scope.isStale` (a
 *     numeric-expressId predicate).
 *   - `clearAllModels()` called on its own, outside a federated (re-)load —
 *     `modelSlice.ts` and `selectionSlice.teardown.ts` both document that
 *     `clearAllModels()` has call sites (e.g. `GeoreferencingPanel.tsx`'s
 *     `reloadModelsForAlignment`) that are not followed by
 *     `resetViewerState()`.
 *   - a non-federated (STEP / single-file / GLB) load's `session-reset`
 *     that is not itself preceded by a federation `clearLayerStack()` call
 *     — belt-and-suspenders with `useIfcLoader.ts`'s explicit call, which
 *     this contribution does not replace: `useIfcLoader.ts` clears eagerly
 *     before parsing so `LayersPanel.tsx` cannot render a moment of a
 *     previous composition beside a loading spinner, while this arm is what
 *     survives any load path that forgets that call.
 *
 * `layersPanelVisible` resets to `false` ONLY on `session-reset`, matching
 * `bcfSlice.teardown.ts` / `idsSlice.teardown.ts` / `sheetSlice.teardown.ts`:
 * a genuinely new file (including a non-IFCX one) should not keep a federated
 * layers panel docked open, but removing one layer out of a live federation,
 * or clearing all models without a fresh load queued right behind it, leaves
 * the panel open over now-empty composition data rather than yanking it
 * closed under the user mid-session — the same choice those three panels
 * already make for `model-removed` / `all-models-cleared`.
 */

import { defineSliceTeardown } from '../teardown.js';
import type { LayerStackSlice } from './layerStackSlice.js';

const emptyStackPatch: Pick<
  LayerStackSlice,
  'layerStack' | 'layerStackPathToId' | 'layerStackModelId' | 'layerStackDiff' | 'layerDiffBusy'
> = {
  layerStack: [],
  layerStackPathToId: null,
  layerStackModelId: null,
  layerStackDiff: null,
  layerDiffBusy: false,
};

export const layerStackTeardown = defineSliceTeardown(
  'layerStackSlice',
  ['layerStack', 'layerStackPathToId', 'layerStackModelId', 'layerStackDiff', 'layerDiffBusy', 'layersPanelVisible'],
  {
    'session-reset': () => ({
      ...emptyStackPatch,
      layersPanelVisible: false,
    }),
    'model-removed': (scope, state) => (state.layerStackModelId === scope.modelId ? emptyStackPatch : {}),
    'all-models-cleared': () => emptyStackPatch,
  },
);
