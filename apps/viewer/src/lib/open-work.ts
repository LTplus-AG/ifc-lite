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
 * saved. Nobody can ask them all, so anything typed or chosen in this tab counts as open from then on.
 */
let entered = false;
export function watchForEntries(page: Document): void {
  const note = ({ target }: Event) => {
    if (!(target as Element | null)?.matches?.('input[type="file"]')) entered = true;
  };
  for (const type of ['input', 'change']) page.addEventListener(type, note, { capture: true, passive: true });
}

/** Test-only. */
export function __resetEntriesForTests(): void {
  entered = false;
}

/** A model, a load in progress, surroundings, unsaved changes or drafts, or something entered in this tab. */
export function hasOpenWork(state: OpenWorkState): boolean {
  return state.models.size > 0 || state.ifcDataStore !== null || state.geometryResult !== null
    || state.loading || state.geometryStreamingActive || state.siteContextAbort !== null
    || hasUnsavedChanges(state) || hasUnsavedDrafts(state) || entered;
}
