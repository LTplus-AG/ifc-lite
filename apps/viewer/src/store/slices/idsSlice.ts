/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IDS (Information Delivery Specification) state slice. Manages IDS
 * validation state, results, and viewer integration.
 */

import type { StateCreator } from 'zustand';
import { endIdsRowFocusPresentation } from '../../lib/ids/visibility-ownership.js';
import { endIdsColorPresentation } from '../../lib/ids/color-ownership.js';
import { createValidationReportActions } from './idsSlice.validation-report.js';
import type { IDSDisplayOptions, IDSSlice } from './idsSlice.types.js';

export type {
  IDSDisplayOptions,
  IDSFilterMode,
  IDSIsolationScope,
  IDSIsolateMode,
  IDSFocusMode,
  IdsTargetFilter,
  IDSSliceState,
  IDSSlice,
} from './idsSlice.types.js';

// ============================================================================
// Default Values
// ============================================================================

const DEFAULT_DISPLAY_OPTIONS: IDSDisplayOptions = {
  highlightFailed: true,
  highlightPassed: false,
  failedColor: [0.9, 0.2, 0.2, 1.0], // Red
  passedColor: [0.2, 0.8, 0.2, 1.0], // Green
};

// ============================================================================
// Slice Creator
// ============================================================================

/**
 * End the per-row focus presentation (#2867) before a state change discards
 * the report the focused row belonged to.
 *
 * ORDER is load-bearing, and it is the same order `endClashScenePresentation`
 * documents: RELEASE the shared channel first, THEN let the caller's `set()`
 * null the record. Nulling first leaves the release reading `null`, finding
 * nothing to release, and leaving a row isolation standing over a report that
 * no longer exists — `isEntityVisible` false for everything, with nothing on
 * screen to explain it.
 *
 * The release is ownership-scoped, so a clash focus, a spaces X-ray or IDS's
 * own set-level isolation occupying the channel instead is left alone.
 */
function endIdsRowFocus(get: () => IDSSlice): void {
  // The report's red/green goes with it (#6373). First: it restores the whole
  // channel, which also takes the row's focus tint off before the next line looks.
  endIdsColorPresentation(get());
  endIdsRowFocusPresentation(get());
}

export const createIdsSlice: StateCreator<IDSSlice, [], [], IDSSlice> = (set, get) => ({
  // Initial state
  idsTargetFilter: null,
  setIdsTargetFilter: update => set(state => ({ idsTargetFilter: update(state.idsTargetFilter) })),
  idsDocument: null,
  idsAuditReport: null,
  idsAuditing: false,
  idsValidationReport: null, currentValidationReport: null,
  validationSource: null,
  idsActiveSpecificationId: null,
  idsActiveEntityId: null,
  idsPanelVisible: false,
  idsLoading: false,
  idsProgress: null,
  idsError: null,
  idsLocale: 'en',
  idsDisplayOptions: DEFAULT_DISPLAY_OPTIONS,
  idsFilterMode: 'all',
  idsIsolationScope: 'ids',
  idsIsolateMode: null,
  // Ghost by default, exactly as `clashFocusMode` is: the reported problem is
  // that the activated element cannot be FOUND, and ghosting is the only mode
  // that both removes the surrounding clutter and keeps enough of the building
  // on screen to tell where in it you are landed. `isolate` answers the first
  // half and loses the context; `highlight` answers neither on its own.
  idsFocusMode: 'ghost',
  idsFocusVisibilityOwned: null,
  idsColorsShown: true,
  idsColorRevision: null,
  idsFailedEntityIds: new Set(),
  idsPassedEntityIds: new Set(),

  // Document actions
  setIdsDocument: (idsDocument) => {
    // A new document invalidates the report the focused row came from, so the
    // row focus's claim on the shared channels ends here too.
    endIdsRowFocus(get);
    set({
      idsDocument,
      // Loading a new document invalidates any previous audit/validation
      // results — they were tied to a specific document instance. That
      // includes `idsIsolateMode`: it drives the isolate-button "pressed"
      // state and the 3D isolation built from the now-discarded report, so
      // it must be cleared here exactly like `clearIdsValidationReport`
      // clears it — otherwise the panel keeps showing an isolate mode as
      // active for a report that no longer exists.
      idsAuditReport: null,
      idsValidationReport: null, currentValidationReport: null,
      validationSource: null,
      idsActiveSpecificationId: null,
      idsActiveEntityId: null,
      idsError: null,
      idsFailedEntityIds: new Set(),
      idsPassedEntityIds: new Set(),
      idsIsolationScope: 'ids',
      idsIsolateMode: null,
      idsFocusVisibilityOwned: null,
    });
  },

  clearIdsDocument: () => {
    // `useIDS.clearIDS` bumps `validationEpochRef` right before calling this,
    // so a `runValidation()` still in flight sees `stillWantedValidation` go
    // false and skips its OWN `finally` reset of `idsLoading`/`idsProgress`
    // (by design — that call is no longer the current one and must not flip
    // busy state out from under whatever superseded it). Nothing else then
    // ever turns them off, so the clear itself has to (PR #2837 review):
    // without this, a clear that lands mid-run leaves the UI showing a
    // validation spinner that never resolves.
    // `endIdsRowFocus` runs first for the same reason it does in
    // `setIdsDocument`: the release must precede the record being nulled.
    endIdsRowFocus(get);
    set({
      idsDocument: null,
      idsAuditReport: null,
      idsValidationReport: null, currentValidationReport: null,
      validationSource: null,
      idsActiveSpecificationId: null,
      idsActiveEntityId: null,
      idsError: null,
      idsFailedEntityIds: new Set(),
      idsPassedEntityIds: new Set(),
      idsLoading: false,
      idsProgress: null,
      idsIsolationScope: 'ids',
      idsIsolateMode: null,
      idsFocusVisibilityOwned: null,
    });
  },

  // Audit actions
  setIdsAuditReport: (idsAuditReport) => set({ idsAuditReport }),
  setIdsAuditing: (idsAuditing) => set({ idsAuditing }),

  // Validation actions
  ...createValidationReportActions(set, get, () => endIdsRowFocus(get)),

  setIdsProgress: (idsProgress) => set({ idsProgress }),

  // Selection actions
  setIdsActiveSpecification: (idsActiveSpecificationId) =>
    set({
      idsActiveSpecificationId,
      idsActiveEntityId: null,
    }),

  setIdsActiveEntity: (idsActiveEntityId) => set({ idsActiveEntityId }),

  // UI actions
  setIdsPanelVisible: (idsPanelVisible) => set({ idsPanelVisible }),

  toggleIdsPanel: () => set((state) => ({ idsPanelVisible: !state.idsPanelVisible })),

  setIdsLoading: (idsLoading) => set({ idsLoading }),

  // Setting an error ends the run; but CLEARING the error (idsError =
  // null, e.g. at the start of a validation run) must NOT flip loading
  // off — doing so kept the progress UI, which is gated on `loading`,
  // hidden for the entire run even though progress was streaming in.
  setIdsError: (idsError) =>
    set(idsError !== null ? { idsError, idsLoading: false } : { idsError }),

  setIdsLocale: (idsLocale) => set({ idsLocale }),

  setIdsDisplayOptions: (options) =>
    set((state) => ({
      idsDisplayOptions: { ...state.idsDisplayOptions, ...options },
    })),

  setIdsFilterMode: (idsFilterMode) => set({ idsFilterMode }),

  setIdsIsolationScope: (idsIsolationScope) => set({ idsIsolationScope }),

  setIdsIsolateMode: (idsIsolateMode) => set({ idsIsolateMode }),

  setIdsFocusMode: (idsFocusMode) => set({ idsFocusMode }),

  setIdsFocusVisibilityOwned: (idsFocusVisibilityOwned) => set({ idsFocusVisibilityOwned }),
  setIdsColorsShown: (idsColorsShown) => set({ idsColorsShown }),
  setIdsColorRevision: (idsColorRevision) => set({ idsColorRevision }),

  // Utility getters
  getActiveSpecificationResult: () => {
    const state = get();
    if (!state.idsValidationReport || !state.idsActiveSpecificationId) {
      return null;
    }
    return (
      state.idsValidationReport.specificationResults.find(
        (r) => r.specification.id === state.idsActiveSpecificationId
      ) || null
    );
  },

  getFailedEntitiesForSpec: (specId) => {
    const state = get();
    if (!state.idsValidationReport) return [];

    const specResult = state.idsValidationReport.specificationResults.find(
      (r) => r.specification.id === specId
    );
    if (!specResult) return [];

    return specResult.entityResults.filter((e) => !e.passed);
  },

  getPassedEntitiesForSpec: (specId) => {
    const state = get();
    if (!state.idsValidationReport) return [];

    const specResult = state.idsValidationReport.specificationResults.find(
      (r) => r.specification.id === specId
    );
    if (!specResult) return [];

    return specResult.entityResults.filter((e) => e.passed);
  },

  getEntityResultById: (modelId, expressId) => {
    const state = get();
    if (!state.idsValidationReport) return null;

    for (const specResult of state.idsValidationReport.specificationResults) {
      for (const entityResult of specResult.entityResults) {
        if (
          entityResult.modelId === modelId &&
          entityResult.expressId === expressId
        ) {
          return entityResult;
        }
      }
    }
    return null;
  },

  isEntityFailed: (modelId, expressId) => {
    const state = get();
    return state.idsFailedEntityIds.has(`${modelId}:${expressId}`);
  },

  isEntityPassed: (modelId, expressId) => {
    const state = get();
    return state.idsPassedEntityIds.has(`${modelId}:${expressId}`);
  },
});
