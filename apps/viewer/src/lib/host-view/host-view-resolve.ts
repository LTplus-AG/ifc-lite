/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How a saved view's references meet the open models (lazy chunk).
 *
 * Invariants:
 * - A reference names a model by its exact id (a federation slot id, or
 *   `processed:<sha256>` for a single processed model) and resolves only in
 *   that model. It never falls back to another model, whatever GlobalIds the
 *   models share.
 * - A model that is not open (a failed or skipped slot) resolves nothing:
 *   its references are reported as skipped, with the reason.
 * - A reference without a model (an older view) resolves only when exactly
 *   one open model holds its GlobalId; two holders make it ambiguous.
 * - A model that is open but has no properties (a failed load) resolves
 *   nothing either.
 */

import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { HostViewSkippedElement, HostViewSkipReason } from '@ifc-lite/host-protocol';
import type { HostViewElement } from './host-view';

export type SkipReason = HostViewSkipReason;

export type SkippedElement = HostViewSkippedElement;

export interface ResolvedElements {
  ids: number[];
  skipped: SkippedElement[];
}

function localId(modelId: string, globalId: string): number | null {
  const local = useViewerStore.getState().models.get(modelId)?.ifcDataStore?.entities?.getExpressIdByGlobalId(globalId);
  return local !== undefined && local > 0 ? local : null;
}

/** Renderer ids for the elements, and every element that resolved to none, with why. */
export function resolveElements(elements: readonly HostViewElement[]): ResolvedElements {
  const state = useViewerStore.getState();
  const ids: number[] = [];
  const skipped: SkippedElement[] = [];
  const skip = (element: HostViewElement, reason: SkipReason) => { skipped.push({ ...element, reason }); };
  for (const element of elements) {
    if (element.model !== undefined) {
      const model = state.models.get(element.model);
      if (!model || model.loadState === 'error') { skip(element, 'model-not-loaded'); continue; }
      const local = localId(element.model, element.globalId);
      // The same model-map offset the BCF viewpoint lookup uses (hooks/bcfIdLookup.ts).
      if (local === null) skip(element, 'not-in-model');
      else ids.push(toGlobalIdFromModels(state.models, element.model, local));
      continue;
    }
    if (state.models.size === 0) {
      // A model opened without federation keeps its data in the single-model store.
      const local = state.ifcDataStore?.entities?.getExpressIdByGlobalId(element.globalId);
      if (local !== undefined && local > 0) ids.push(local);
      else skip(element, 'not-in-model');
      continue;
    }
    // A failed model is not open: it never counts as a holder (it would make a reference ambiguous).
    const holders = [...state.models.values()].filter((m) => m.loadState !== 'error').map((m) => m.id).flatMap((modelId) => {
      const local = localId(modelId, element.globalId);
      return local === null ? [] : [toGlobalIdFromModels(state.models, modelId, local)];
    });
    if (holders.length === 1) ids.push(holders[0]);
    else skip(element, holders.length === 0 ? 'not-in-model' : 'ambiguous');
  }
  return { ids, skipped };
}

/**
 * The visibility each open model gets: shown if in `visible`, hidden if in
 * `hidden`, unchanged if in neither. Without `hidden` (older views) every
 * open model not in `visible` is hidden. Ids no open model has are returned
 * (not open, or failed) as `notLoaded`; a failed model is left as it is.
 */
export function resolveModelVisibility(models: { visible: string[]; hidden?: string[] }): { target: Map<string, boolean>; notLoaded: string[] } {
  const state = useViewerStore.getState();
  // A failed load is listed but not open: it is reported with the models that never opened, not as applied.
  const open = new Set([...state.models.values()].filter((model) => model.loadState !== 'error').map((model) => model.id));
  const named = [...models.visible, ...(models.hidden ?? [])];
  const notLoaded = named.filter((id) => !open.has(id));
  const shown = new Set(models.visible);
  const hidden = models.hidden ? new Set(models.hidden) : null;
  const target = new Map<string, boolean>();
  for (const id of open) {
    if (shown.has(id)) target.set(id, true);
    else if (!hidden || hidden.has(id)) target.set(id, false);
  }
  return { target, notLoaded };
}
