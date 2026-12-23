/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a page reload would take away from the user right now. An automatic
 * reload happens only when nothing is open (./missing-file.ts).
 */

import { totalChangeCount, collectChangedModels, type ChangesExportState } from './export/model-changes.js';

export interface OpenWorkState extends ChangesExportState {
  loading: boolean;
  geometryStreamingActive: boolean;
  /** The surroundings request that is running, if any. Loaded surroundings are models. */
  siteContextAbort: AbortController | null;
}

export function hasUnsavedChanges(state: ChangesExportState): boolean {
  return totalChangeCount(collectChangedModels(state)) > 0;
}

/** A model, a load in progress, surroundings or unsaved changes. */
export function hasOpenWork(state: OpenWorkState): boolean {
  return state.models.size > 0 || state.ifcDataStore !== null || state.geometryResult !== null
    || state.loading || state.geometryStreamingActive || state.siteContextAbort !== null
    || hasUnsavedChanges(state);
}
