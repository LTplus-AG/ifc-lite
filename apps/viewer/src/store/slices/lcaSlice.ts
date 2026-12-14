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

    setLcaOverride: (override) => step((h) => commit(h, withOverride(h.present, override))),
    removeLcaOverride: (materialName) => step((h) => commit(h, withoutOverride(h.present, materialName))),
    clearLcaOverrides: () => step((h) => commit(h, [])),
    undoLcaOverride: () => step(undo),
    redoLcaOverride: () => step(redo),
    setLcaIndicator: (lcaIndicator) => set({ lcaIndicator }),
    setLcaColoursShown: (lcaColoursShown) => set({ lcaColoursShown }),
  };
};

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
