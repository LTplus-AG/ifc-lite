/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a page reload would take away from the user right now. An automatic
 * reload happens only when nothing is open (./missing-file.ts).
 */

import type { BcfAutosaveStatus } from './bcf-project/autosave.js';
import { totalChangeCount, collectChangedModels, type ChangesExportState } from './export/model-changes.js';

/** Work that needs no model. */
export interface DraftState {
  scriptEditorDirty: boolean;
  flowDirty: boolean;
  bcfProject: unknown;
  bcfAutosaveStatus: BcfAutosaveStatus;
}

export interface OpenWorkState extends ChangesExportState, DraftState {
  loading: boolean;
  geometryStreamingActive: boolean;
  /** The surroundings request that is running, if any. Loaded surroundings are models. */
  siteContextAbort: AbortController | null;
}

export function hasUnsavedChanges(state: ChangesExportState): boolean {
  return totalChangeCount(collectChangedModels(state)) > 0;
}

/** A script or flow with unsaved edits, or a BCF project the browser has not stored. They are only in memory. */
export function hasUnsavedDrafts(state: DraftState): boolean {
  return state.scriptEditorDirty || state.flowDirty || (state.bcfProject !== null && state.bcfAutosaveStatus !== 'saved');
}

/**
 * Many editors (lists, lenses, charts, BCF topics, the chat) keep what is being entered to themselves until it is
 * saved, and nobody can ask them all. So a page the user clicked or typed on counts as open, and so does one whose
 * browser does not say.
 */
export function pageWasUsed(): boolean {
  return typeof navigator === 'undefined' || navigator.userActivation?.hasBeenActive !== false;
}

/** A model, a load in progress, surroundings, unsaved changes or drafts, or a page the user has used at all. */
export function hasOpenWork(state: OpenWorkState): boolean {
  return state.models.size > 0 || state.ifcDataStore !== null || state.geometryResult !== null
    || state.loading || state.geometryStreamingActive || state.siteContextAbort !== null
    || hasUnsavedChanges(state) || hasUnsavedDrafts(state) || pageWasUsed();
}
