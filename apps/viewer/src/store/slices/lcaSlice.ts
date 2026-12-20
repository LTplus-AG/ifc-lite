/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LCA panel state (#13356): the what-if overrides with their undo history,
 * the indicator shown, and whether elements are coloured by it. The
 * assessment itself is derived from the loaded models, not stored.
 */

import type { StateCreator } from 'zustand';
import type { IndicatorKey, Override } from '@ifc-lite/lca';
import { commit, EMPTY_HISTORY, redo, undo, withOverride, withoutOverride, type OverrideHistory } from '@/lib/lca/override-history';
import { defineSliceTeardown, type TeardownState } from '../teardown.js';

export interface LcaSlice {
  lcaOverrides: OverrideHistory;
  lcaIndicator: IndicatorKey;
  lcaColoursShown: boolean;

  setLcaOverride: (override: Override) => void;
  removeLcaOverride: (materialName: string) => void;
  clearLcaOverrides: () => void;
  undoLcaOverride: () => void;
  redoLcaOverride: () => void;
  setLcaIndicator: (indicator: IndicatorKey) => void;
  setLcaColoursShown: (shown: boolean) => void;
}

export const createLcaSlice: StateCreator<LcaSlice, [], [], LcaSlice> = (set, get) => {
  // A step that changes nothing returns the same history, and stores nothing.
  const step = (next: (history: OverrideHistory) => OverrideHistory) => {
    const history = get().lcaOverrides;
    const stepped = next(history);
    if (stepped !== history) set({ lcaOverrides: stepped });
  };
  return {
    lcaOverrides: EMPTY_HISTORY,
    lcaIndicator: 'gwp',
    lcaColoursShown: false,

    setLcaOverride: (override) => {
      const valid = validOverride(override);
      if (valid) step((h) => commit(h, withOverride(h.present, valid)));
    },
    removeLcaOverride: (materialName) => step((h) => commit(h, withoutOverride(h.present, materialName))),
    clearLcaOverrides: () => step((h) => commit(h, [])),
    undoLcaOverride: () => step(undo),
    redoLcaOverride: () => step(redo),
    setLcaIndicator: (lcaIndicator) => set({ lcaIndicator }),
    setLcaColoursShown: (lcaColoursShown) => set({ lcaColoursShown }),
  };
};

/**
 * The override as the calculation expects it, or null for one it would
 * reject: a blank material, or a factor that is not a finite number >= 0.
 * A factor of 1 is no factor, so the same what-if is one undo step either way.
 */
function validOverride(override: Override): Override | null {
  const { materialName, code, quantityFactor: factor } = override;
  if (!materialName.trim() || !code) return null;
  if (factor === undefined || factor === 1) return { materialName, code };
  if (!Number.isFinite(factor) || factor < 0) return null;
  return { materialName, code, quantityFactor: factor + 0 }; // + 0 turns -0 into 0
}

/** The impact-colour overlay layer. Defined here, not with the colours, so the eager store does not pull them in. */
export const LCA_OVERLAY_LAYER_ID = 'lca-impact';

/** Also drops the impact colours, which outlive the panel while they are on; other overlay layers stay. */
const reset = (_: unknown, { overlayLayers }: TeardownState) => {
  if (!overlayLayers?.has(LCA_OVERLAY_LAYER_ID)) return { lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false };
  const layers = new Map(overlayLayers);
  layers.delete(LCA_OVERLAY_LAYER_ID);
  return { lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false, overlayLayers: layers };
};

/** Overrides name the assessed models' materials: they go with those models. The indicator is a preference. */
export const lcaTeardown = defineSliceTeardown(
  'lcaSlice',
  ['lcaOverrides', 'lcaColoursShown', 'overlayLayers'],
  {
    'session-reset': reset,
    // Overrides are keyed by material name, which the remaining models may
    // still use; with the last model gone they name nothing.
    // Decided from the models left, not the active id, which can be null with models loaded.
    'model-removed': (scope, state) => ([...(state.models?.keys() ?? [])].some((id) => id !== scope.modelId) ? {} : reset(scope, state)),
    'all-models-cleared': reset,
  },
);
