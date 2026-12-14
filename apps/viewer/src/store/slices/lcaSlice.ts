/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LCA panel state (#13356): the what-if overrides with their undo history,
 * the indicator shown, and whether elements are coloured by it. The
 * assessment itself is derived from the loaded models, not stored.
 */

import type { StateCreator } from 'zustand';
import { materialKey, type IndicatorKey, type Override } from '@ifc-lite/lca';
import { commit, EMPTY_HISTORY, redo, undo, withOverride, withoutOverride, type OverrideHistory } from '@/lib/lca/override-history';
import { defineSliceTeardown } from '../teardown.js';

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

export const createLcaSlice: StateCreator<LcaSlice, [], [], LcaSlice> = (set, get) => ({
  lcaOverrides: EMPTY_HISTORY,
  lcaIndicator: 'gwp',
  lcaColoursShown: false,

  setLcaOverride: (override) => {
    const history = get().lcaOverrides;
    const same = history.present.find((o) => materialKey(o.materialName) === materialKey(override.materialName));
    // Re-applying the same what-if is not an undo step.
    if (same && same.code === override.code && same.quantityFactor === override.quantityFactor) return;
    set({ lcaOverrides: commit(history, withOverride(history.present, override)) });
  },
  removeLcaOverride: (materialName) => {
    const history = get().lcaOverrides;
    const next = withoutOverride(history.present, materialName);
    if (next.length !== history.present.length) set({ lcaOverrides: commit(history, next) });
  },
  clearLcaOverrides: () => {
    const history = get().lcaOverrides;
    if (history.present.length) set({ lcaOverrides: commit(history, []) });
  },
  undoLcaOverride: () => set({ lcaOverrides: undo(get().lcaOverrides) }),
  redoLcaOverride: () => set({ lcaOverrides: redo(get().lcaOverrides) }),
  setLcaIndicator: (lcaIndicator) => set({ lcaIndicator }),
  setLcaColoursShown: (lcaColoursShown) => set({ lcaColoursShown }),
});

/** Overrides name the assessed models' materials: they go with those models. The indicator is a preference. */
export const lcaTeardown = defineSliceTeardown(
  'lcaSlice',
  ['lcaOverrides', 'lcaColoursShown'],
  {
    'session-reset': () => ({ lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false }),
    // Overrides are keyed by material name, which the remaining models may still use.
    'model-removed': () => ({}),
    'all-models-cleared': () => ({ lcaOverrides: EMPTY_HISTORY, lcaColoursShown: false }),
  },
);
