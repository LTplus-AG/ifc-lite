/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * LCA panel state (#13356): active data source (`kbob` | `oekobaudat`),
 * per-source what-if overrides with independent undo/redo history, the
 * indicator shown, and whether elements are coloured by it. The assessment
 * itself is derived from the loaded models, not stored.
 */

import type { StateCreator } from 'zustand';
import type { IndicatorKey, OpenEpdFileInput, Override } from '@ifc-lite/lca';
import { commit, EMPTY_HISTORY, redo, undo, withOverride, withoutOverride, type OverrideHistory } from '@/lib/lca/override-history';
import { defineSliceTeardown, type TeardownState } from '../teardown.js';

export type LcaSourceId = 'kbob' | 'oekobaudat' | 'openepd';

const EMPTY_BY_SOURCE: Readonly<Record<LcaSourceId, OverrideHistory>> = {
  kbob: EMPTY_HISTORY,
  oekobaudat: EMPTY_HISTORY,
  openepd: EMPTY_HISTORY,
};

export interface LcaSlice {
  lcaSource: LcaSourceId;
  lcaOverridesBySource: Readonly<Record<LcaSourceId, OverrideHistory>>;
  /** Active source's override history (kept in sync with `lcaOverridesBySource[lcaSource]`). */
  lcaOverrides: OverrideHistory;
  lcaIndicator: IndicatorKey;
  lcaColoursShown: boolean;
  /** User-imported openEPD JSON files held in memory for the current browser session only. */
  lcaOpenEpdFiles: readonly OpenEpdFileInput[];

  setLcaSource: (source: LcaSourceId) => void;
  setLcaOverride: (override: Override) => void;
  removeLcaOverride: (materialName: string) => void;
  clearLcaOverrides: () => void;
  undoLcaOverride: () => void;
  redoLcaOverride: () => void;
  setLcaIndicator: (indicator: IndicatorKey) => void;
  setLcaColoursShown: (shown: boolean) => void;
  addLcaOpenEpdFiles: (files: readonly OpenEpdFileInput[]) => void;
  removeLcaOpenEpdFile: (fileName: string) => void;
  clearLcaOpenEpdFiles: () => void;
}

export const createLcaSlice: StateCreator<LcaSlice, [], [], LcaSlice> = (set, get) => {
  // A step that changes nothing returns the same history, and stores nothing.
  const step = (next: (history: OverrideHistory) => OverrideHistory) => {
    const { lcaSource, lcaOverrides, lcaOverridesBySource } = get();
    const stepped = next(lcaOverrides);
    if (stepped !== lcaOverrides) {
      set({
        lcaOverrides: stepped,
        lcaOverridesBySource: { ...lcaOverridesBySource, [lcaSource]: stepped },
      });
    }
  };
  return {
    lcaSource: 'kbob',
    lcaOverridesBySource: EMPTY_BY_SOURCE,
    lcaOverrides: EMPTY_HISTORY,
    lcaIndicator: 'gwp',
    lcaColoursShown: false,
    lcaOpenEpdFiles: [],

    setLcaSource: (nextSource) => {
      const { lcaSource, lcaOverrides, lcaOverridesBySource, lcaIndicator } = get();
      if (nextSource === lcaSource) return;
      const saved = { ...lcaOverridesBySource, [lcaSource]: lcaOverrides };
      const restored = saved[nextSource] ?? EMPTY_HISTORY;
      // EN 15804 sources (ÖKOBAUDAT, openEPD) only publish GWP among panel indicators.
      const nextIndicator = nextSource === 'kbob' ? lcaIndicator : 'gwp';
      set({
        lcaSource: nextSource,
        lcaOverridesBySource: saved,
        lcaOverrides: restored,
        lcaIndicator: nextIndicator,
      });
    },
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
    addLcaOpenEpdFiles: (incoming) => {
      if (incoming.length === 0) return;
      const current = get().lcaOpenEpdFiles;
      const byName = new Map(current.map((f) => [f.fileName, f]));
      for (const file of incoming) byName.set(file.fileName, file);
      set({ lcaOpenEpdFiles: [...byName.values()] });
    },
    removeLcaOpenEpdFile: (fileName) => {
      const current = get().lcaOpenEpdFiles;
      const next = current.filter((f) => f.fileName !== fileName);
      if (next.length !== current.length) set({ lcaOpenEpdFiles: next });
    },
    clearLcaOpenEpdFiles: () => {
      if (get().lcaOpenEpdFiles.length > 0) set({ lcaOpenEpdFiles: [] });
    },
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
  const base = { lcaOverrides: EMPTY_HISTORY, lcaOverridesBySource: EMPTY_BY_SOURCE, lcaColoursShown: false };
  if (!overlayLayers?.has(LCA_OVERLAY_LAYER_ID)) return base;
  const layers = new Map(overlayLayers);
  layers.delete(LCA_OVERLAY_LAYER_ID);
  return { ...base, overlayLayers: layers };
};

/** Overrides name the assessed models' materials: they go with those models. Source and indicator stay preferences. */
export const lcaTeardown = defineSliceTeardown(
  'lcaSlice',
  ['lcaOverrides', 'lcaOverridesBySource', 'lcaColoursShown', 'overlayLayers'],
  {
    'session-reset': reset,
    'model-removed': (scope, state) => ([...(state.models?.keys() ?? [])].some((id) => id !== scope.modelId) ? {} : reset(scope, state)),
    'all-models-cleared': reset,
  },
);
