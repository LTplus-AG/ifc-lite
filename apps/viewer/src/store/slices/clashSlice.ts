/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash detection panel state (Phase 1). Detection itself lives in
 * `@ifc-lite/clash`; this slice holds the panel's UI state, the last result,
 * and the user's persisted detection settings + rule presets (see
 * `lib/clash/persistence.ts`, modeled on the lens slice). Orchestration
 * (gathering elements, running the engine, applying colors / selection /
 * camera, BCF export) lives in the `useClash` hook.
 */

import type { StateCreator } from 'zustand';
import { CLASH_REVIEW_STATUSES } from '@ifc-lite/clash';
import {
  buildInitialPresets,
  loadExclusions,
  loadReviews,
  loadSettings,
  saveSettings,
  CLASH_BOUNDS,
  clampToBounds,
  DEFAULT_CLASH_SETTINGS,
  type ClashGlobalSettings,
} from '@/lib/clash/persistence';
import { deriveGroups } from './clash-result-projection';
import { createClashRuleSetActions } from './clashSlice.presetActions';
import { reportClashSettingsSaveFailure } from '@/lib/clash/settings-save-notice';
import { clearLastPublishedClashRun } from '@/lib/clash/host-run-publish';
import { clashElementCache } from '@/lib/clash/element-cache';
import type { ClashSlice } from './clashSlice.types';
import { safeStorageGet, safeStorageSet } from '@/utils/safeStorage';

/** localStorage key of the clash panel's "list only" preference, namespaced like the other `ifc-lite:` panel preferences. */
export const CLASH_LIST_ONLY_KEY = 'ifc-lite:clash:list-only';
export type { ClashSlice, ClashFocusMode, ClashPreset } from './clashSlice.types';

/**
 * The intersection-solid state machine at rest. One definition, spread by every
 * action that returns it to `'none'`, so a field added to the machine cannot be
 * forgotten by one of them.
 */
const CLASH_SOLID_RESET = {
  clashSolidStatus: 'none',
  clashSolidMesh: null,
  clashSolidVolumeM3: 0,
  clashSolidReason: null,
  clashSolidThicknessM: 0,
  clashSolidRequiredM: 0,
  clashSolidSeeThrough: null,
} as const satisfies Partial<ClashSlice>;

/**
 * Everything `focusClash` paints into the scene for ONE clash, at rest: the
 * solid plus the pair tint, the contact marker and the selected id. The single
 * source of truth behind `clearClashFocus` — and spread by `clearClash` too, so
 * the two can never drift into clearing different subsets.
 *
 * `clashVisibilityOwned` is here too — the CLAIM on the shared isolation/ghost
 * channels, not the channels themselves. Ending a focus ends the claim, whether
 * or not the caller also cleared the channel. Every by-hand "clear both channels"
 * path (`useClash.clearHighlight` / `clearAll`, `ClashPanel`'s unmount, the clash
 * tour cleanup, `homeView`) already routes through `clearClashFocus` /
 * `clearClash`, so all of them drop the claim by construction rather than by each
 * remembering to. Left standing, a stale record goes matching → cleared →
 * MATCHING AGAIN the moment another owner installs an equal set, and the next
 * model-lifecycle teardown destroys that owner's ghost (#2654 fourth review).
 *
 * This is safe ONLY because every caller releases before it clears:
 * `useClash.discardSolidPresentation` calls `releaseClashVisibility()` first,
 * and `endClashScenePresentation` (`lib/clash/visibility-ownership.ts`) releases
 * in its step 1 and clears in its step 2 — see the ordering note there. Clearing
 * first would null the record under the release, which would then find nothing
 * to release and silently leave clash's own ghost/isolation on screen.
 *
 * The visibility CHANNELS themselves stay out: `clearClashFocus()` also runs at
 * RUN START, where the release must stay ownership-aware so a user's X-ray
 * survives `run()` (#2662 P2, `useClash.run-preserves-isolation.test.tsx`).
 *
 * `clashSolidRequestSeq` is deliberately NOT here: it is a monotonic counter,
 * not a resettable field, and each action bumps it off its own current value.
 */
const CLASH_FOCUS_RESET = {
  ...CLASH_SOLID_RESET,
  clashSelectedId: null,
  clashHighlightColors: null,
  clashOverlapBox: null,
  clashContactLines: null,
  clashVisibilityOwned: null,
} as const satisfies Partial<ClashSlice>;

/** Build the persisted settings blob from current slice state. */
export function snapshotSettings(s: ClashSlice): ClashGlobalSettings {
  return {
    mode: s.clashMode,
    tolerance: s.clashTolerance,
    clearance: s.clashClearance,
    duplicateTolerance: s.clashDuplicateTolerance,
    clusterEpsilon: s.clashClusterEpsilon,
    reportTouch: s.clashReportTouch,
    groupBy: s.clashGroupBy,
  };
}

export const createClashSlice: StateCreator<ClashSlice, [], [], ClashSlice> = (set, get) => {
  const initial = loadSettings();
  /**
   * Whether this session has already reported a refused settings write. Lives
   * in the store's closure, so "once" means once per store instance.
   */
  let settingsSaveFailureReported = false;
  /**
   * Persist the current settings snapshot after a state change.
   *
   * The caller has already committed the change with `set`, and that stays
   * committed even when the write is refused (quota, or storage blocked by the
   * browser's site settings): the detection controls are controlled inputs fed
   * from this state (`NumberField` / `Select` / `Switch` in
   * `ClashSettingsDialog.tsx`), so rolling the commit back would freeze the
   * field the user is typing into. What must not happen is the failure being
   * silent — the setting then reverts on the next reload with nothing said.
   *
   * So: commit, and report the refusal ONCE per session. Once, because these
   * setters fire per keystroke and per spinner step, and a per-write notice
   * would bury the user in duplicates of the same message.
   */
  const persistSettings = () => {
    const result = saveSettings(snapshotSettings(get()));
    const refused = !result.ok;
    if (get().clashSettingsSaveRefused !== refused) set({ clashSettingsSaveRefused: refused });
    if (result.ok || settingsSaveFailureReported) return;
    settingsSaveFailureReported = true;
    reportClashSettingsSaveFailure(result.message);
  };

  return {
    clashPanelVisible: false,
    clashResult: null,
    clashRawResult: null,
    clashGroups: null,
    clashGroupsKind: null,
    clashRunning: false,
    clashError: null, clashErrorKind: null,
    clashRunSeq: 0,
    clashProgress: null,
    clashMode: initial.mode,
    clashTolerance: initial.tolerance,
    clashDuplicateTolerance: initial.duplicateTolerance,
    clashClearance: initial.clearance,
    clashClusterEpsilon: initial.clusterEpsilon,
    clashReportTouch: initial.reportTouch,
    clashGroupBy: initial.groupBy,
    clashSettingsSaveRefused: false,
    clashSortBy: 'severity',
    clashHideTouching: false,
    // Ghost (X-Ray context) by default so clicking a clash immediately reveals
    // the pair through the surrounding geometry instead of leaving it hidden
    // behind opaque elements: the "many times you won't see anything" problem
    // in #1466. The user can still switch to Highlight / Isolate in the panel.
    clashFocusMode: 'ghost',
    clashOpenSection: null,
    clashListOnly: safeStorageGet(CLASH_LIST_ONLY_KEY) === '1',
    clashListOnlyChoice: null,
    clashPresets: buildInitialPresets(),
    clashHostRules: null,
    clashReviews: loadReviews(),
    clashReviewsSaveRefused: false,
    clashStatusFilter: new Set(CLASH_REVIEW_STATUSES),
    clashExclusions: loadExclusions(),
    clashExclusionCounts: new Map<string, number>(),
    clashSuppressedCount: 0,
    clashSelectedId: null,
    clashHighlightColors: null,
    clashOverlapBox: null,
    clashContactLines: null,
    showClashRegionBox: true,
    clashSolidStatus: 'none',
    clashSolidMesh: null,
    clashSolidVolumeM3: 0,
    clashSolidReason: null,
    clashSolidThicknessM: 0,
    clashSolidRequiredM: 0,
    clashSolidSeeThrough: null,
    clashSolidRequestSeq: 0,
    clashVisibilityOwned: null,

    setClashPanelVisible: (clashPanelVisible) => set({ clashPanelVisible }),
    toggleClashPanel: () => set((s) => ({ clashPanelVisible: !s.clashPanelVisible })),
    // Stores the RAW run and publishes the exclusion-filtered view (plus its
    // clusters) in the same commit, so no consumer can observe a result that
    // still contains clashes the user excluded.
    setClashResult: (raw, precomputed) => {
      const state = get();
      const usePrecomputed = raw !== null
        && precomputed !== undefined
        && precomputed.rawResult === raw
        && precomputed.rulesRef === state.clashExclusions
        && precomputed.clusterEpsilon === state.clashClusterEpsilon;
      set({
        clashRawResult: raw,
        ...(usePrecomputed
          ? {
              clashResult: precomputed.clashResult,
              clashGroups: precomputed.clashGroups,
              clashGroupsKind: precomputed.clashGroupsKind,
              clashExclusionCounts: precomputed.clashExclusionCounts,
              clashSuppressedCount: precomputed.clashSuppressedCount,
            }
          : deriveGroups(state, raw, state.clashExclusions, state.clashClusterEpsilon, true)),
      });
    },
    setClashGroups: (clashGroups) => set({ clashGroups, clashGroupsKind: clashGroups ? 'manual' : null }),
    bumpClashRunSeq: () => set((s) => ({ clashRunSeq: s.clashRunSeq + 1 })),
    setClashRunning: (clashRunning) => set({ clashRunning }),
    setClashError: (...args) => set({ clashError: args[0], clashErrorKind: args.length === 2 ? args[1] : null }),
    setClashProgress: (clashProgress) => set({ clashProgress }),

    setClashMode: (clashMode) => { set({ clashMode }); persistSettings(); },
    setClashTolerance: (clashTolerance) => {
      set({ clashTolerance: clampToBounds(clashTolerance, CLASH_BOUNDS.tolerance, DEFAULT_CLASH_SETTINGS.tolerance) });
      persistSettings();
    },
    setClashClearance: (clashClearance) => {
      set({ clashClearance: clampToBounds(clashClearance, CLASH_BOUNDS.clearance, DEFAULT_CLASH_SETTINGS.clearance) });
      persistSettings();
    },
    setClashDuplicateTolerance: (clashDuplicateTolerance) => {
      set({ clashDuplicateTolerance: clampToBounds(clashDuplicateTolerance, CLASH_BOUNDS.duplicateTolerance, DEFAULT_CLASH_SETTINGS.duplicateTolerance) });
      persistSettings();
    },
    setClashClusterEpsilon: (clashClusterEpsilon) => {
      const clamped = clampToBounds(clashClusterEpsilon, CLASH_BOUNDS.clusterEpsilon, DEFAULT_CLASH_SETTINGS.clusterEpsilon);
      const state = get();
      // clashGroups is otherwise derived only from setClashResult / commitExclusions
      // (deriveGroups), so without this the Issues view's radius control — which
      // now reads live from this same setting — silently did nothing. `newRun:
      // false` — deriveGroups leaves a 'manual' grouping (duplicate scan) alone.
      set({
        clashClusterEpsilon: clamped,
        ...deriveGroups(state, state.clashRawResult, state.clashExclusions, clamped, false),
      });
      persistSettings();
    },
    setClashReportTouch: (clashReportTouch) => { set({ clashReportTouch }); persistSettings(); },
    setClashGroupBy: (clashGroupBy) => { set({ clashGroupBy }); persistSettings(); },
    // View-state setters: kept in the store (not localStorage) so they survive a
    // panel switch within the session without growing the persisted blob. (#1464)
    setClashSortBy: (clashSortBy) => set({ clashSortBy }),
    setClashHideTouching: (clashHideTouching) => set({ clashHideTouching }),
    setClashFocusMode: (clashFocusMode) => set({ clashFocusMode }),
    setClashOpenSection: (clashOpenSection) => set({ clashOpenSection }),
    setClashListOnly: (clashListOnly, options) => {
      if (options?.persist === false) {
        set({ clashListOnly });
        return;
      }
      safeStorageSet(CLASH_LIST_ONLY_KEY, clashListOnly ? '1' : '0');
      set((state) => ({
        clashListOnly,
        clashListOnlyChoice: { value: clashListOnly, revision: (state.clashListOnlyChoice?.revision ?? 0) + 1 },
      }));
    },
    resetClashSettings: () => {
      const state = get();
      set({
        clashMode: DEFAULT_CLASH_SETTINGS.mode,
        clashTolerance: DEFAULT_CLASH_SETTINGS.tolerance,
        clashClearance: DEFAULT_CLASH_SETTINGS.clearance,
        clashDuplicateTolerance: DEFAULT_CLASH_SETTINGS.duplicateTolerance,
        clashClusterEpsilon: DEFAULT_CLASH_SETTINGS.clusterEpsilon,
        clashReportTouch: DEFAULT_CLASH_SETTINGS.reportTouch,
        clashGroupBy: DEFAULT_CLASH_SETTINGS.groupBy,
        showClashRegionBox: true,
        // The cluster radius may have just changed, so the derived grouping
        // must follow in the same commit, like setClashClusterEpsilon, and
        // for the same reason: without this, existing derived results keep
        // the old radius until the next run. `newRun: false` leaves a manual
        // (duplicate-scan) grouping alone. (#2535)
        ...deriveGroups(
          state,
          state.clashRawResult,
          state.clashExclusions,
          DEFAULT_CLASH_SETTINGS.clusterEpsilon,
          false,
        ),
      });
      persistSettings();
    },

    // Changing (or clearing) which clash is focused always drops any
    // intersection-solid presentation for the PREVIOUS focus and bumps
    // `clashSolidRequestSeq`, invalidating any in-flight compute for it — see
    // the field doc above. `focusClash` re-applies `setClashSolidComputing()`
    // right after this for the newly selected clash, so the momentary `'none'`
    // here is never painted.
    setClashSelectedId: (clashSelectedId) =>
      set((s) => ({
        ...CLASH_SOLID_RESET,
        clashSelectedId,
        clashSolidRequestSeq: s.clashSolidRequestSeq + 1,
      })),
    setClashHighlightColors: (clashHighlightColors) => set({ clashHighlightColors }),
    setClashOverlapBox: (clashOverlapBox) => set({ clashOverlapBox }),
    setClashContactLines: (clashContactLines) => set({ clashContactLines }),
    setShowClashRegionBox: (showClashRegionBox) => set({ showClashRegionBox }),

    setClashSolidComputing: () =>
      set({
        clashSolidStatus: 'computing',
        clashSolidMesh: null,
        clashSolidVolumeM3: 0,
        clashSolidReason: null,
        clashSolidThicknessM: 0,
        clashSolidRequiredM: 0,
        clashSolidSeeThrough: null,
      }),
    setClashSolid: (mesh, volumeM3, seeThrough = null) =>
      set({
        clashSolidStatus: 'solid',
        clashSolidMesh: mesh,
        clashSolidVolumeM3: volumeM3,
        clashSolidReason: null,
        clashSolidThicknessM: 0,
        clashSolidRequiredM: 0,
        clashSolidSeeThrough: seeThrough,
      }),
    setClashSolidUnavailable: (reason, thicknessM, requiredM) =>
      set({
        clashSolidStatus: 'unavailable',
        clashSolidMesh: null,
        clashSolidVolumeM3: 0,
        clashSolidReason: reason,
        clashSolidThicknessM: thicknessM,
        clashSolidRequiredM: requiredM,
        clashSolidSeeThrough: null,
      }),
    clearClashSolid: () =>
      set((s) => ({
        ...CLASH_SOLID_RESET,
        clashSolidRequestSeq: s.clashSolidRequestSeq + 1,
      })),

    setClashVisibilityOwned: (clashVisibilityOwned) => set({ clashVisibilityOwned }),

    // The one complete "stop drawing the focused clash" — see the field doc on
    // the action type. Every teardown path routes through this instead of
    // listing fields, which is what stops the next one from clearing a subset.
    clearClashFocus: () =>
      set((s) => ({
        ...CLASH_FOCUS_RESET,
        clashSolidRequestSeq: s.clashSolidRequestSeq + 1,
      })),

    ...createClashRuleSetActions(set, get),

    clearClash: () => {
      clearLastPublishedClashRun();
      clashElementCache.current = new Map();
      set((s) => ({
        ...CLASH_FOCUS_RESET,
        clashResult: null,
        clashRawResult: null,
        clashExclusionCounts: new Map<string, number>(),
        clashSuppressedCount: 0,
        clashGroups: null,
        clashGroupsKind: null,
        clashRunning: false,
        clashError: null, clashErrorKind: null,
        clashProgress: null,
        clashSolidRequestSeq: s.clashSolidRequestSeq + 1,
      }));
    },
  };
};
