/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { isAbortError } from '@/lib/runs/abort';
import { createRunSlot, IDLE_RUN } from '@/lib/runs/run-slot';
import type { ServerPropertiesOwner, ServerPropertiesRun } from '@/store/slices/serverPropertiesSlice';
import { watchLoadSupersession } from '../modelLoadCanceller.js';
import { federationRegistry, ModelRangeExtensionRefusedError } from '@ifc-lite/renderer/core';
import { withDeferredOverlayCapacity } from '@/store/overlay-capacity';
import { discardOverlappingRetainedEdits } from '@/utils/mutation-view-bookkeeping';
import { getMaxExpressId } from './viewerModelIngest.js';
import { loadPhase } from '@/lib/file-opening-text';

/** The geometry finalizer may still overwrite its placeholder with null. */
function waitForCompletion(modelId: string, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const observe = () => {
      if (!signal.aborted && useViewerStore.getState().models.get(modelId)?.loadState !== 'complete') return;
      stop();
      signal.removeEventListener('abort', observe);
      resolve();
    };
    const stop = useViewerStore.subscribe(observe);
    signal.addEventListener('abort', observe, { once: true });
    observe();
  });
}

interface IdRangeTarget { maxExpressId: number; firstCreated: number; overlaps: boolean }

/** Reads what the hydrated store needs; changes nothing. */
function idRangeTarget(modelId: string, dataStore: IfcDataStore): IdRangeTarget {
  const state = useViewerStore.getState();
  const maxExpressId = Math.max(state.models.get(modelId)?.maxExpressId ?? 0, getMaxExpressId(dataStore, []));
  const firstCreated = state.mutationViews.get(modelId)?.getCreatedExpressIdBounds().lowest ?? 0;
  return { maxExpressId, firstCreated, overlaps: firstCreated > 0 && firstCreated <= maxExpressId };
}

/** Publishes the target and returns the model's ownership bound for the reverse resolvers:
 *  the store's highest id, or the published end when a later model clamps the range.
 *  On a first hydration of a registered model, kept creations the source overlaps are
 *  discarded once the registry granted their IDs; an unregistered primary's are discarded by
 *  the capacity refresher when the source commits. A refresh refuses instead,
 *  leaving the source and the edits made against it untouched. */
function publishIdRange(modelId: string, target: IdRangeTarget, firstHydration: boolean): { maxExpressId: number } {
  const { maxExpressId, firstCreated, overlaps } = target;
  const discard = overlaps && firstHydration;
  let published = maxExpressId;
  // An unregistered primary keeps the single-model `globalId === expressId` fallback.
  if (federationRegistry.hasModel(modelId)) {
    const discardKept = () => discardOverlappingRetainedEdits(useViewerStore.getState(), modelId, maxExpressId);
    try {
      published = federationRegistry.extendModel(modelId, maxExpressId, discard ? 0 : firstCreated);
    } catch (error) {
      // A refusal changes no ownership; a later failure (a listener) may already have granted the IDs.
      if (discard && !(error instanceof ModelRangeExtensionRefusedError)) {
        try { discardKept(); }
        catch (discardError) { console.error(`[Server properties] Discarding kept edits of ${modelId} failed`, discardError); }
      }
      throw error;
    }
    // The registry owns the overlapped IDs now, whether or not this run commits its store.
    if (discard) discardKept();
  } else if (overlaps && !firstHydration) {
    throw new ModelRangeExtensionRefusedError(`Source of ${modelId} grows across unpublished authored IDs from ${firstCreated}`);
  }
  if (published < maxExpressId) console.warn(`[Server properties] Ids ${published + 1}..${maxExpressId} of model ${modelId} lie past the ids a later model owns; those entities cannot be selected or resolved, and the model cannot be edited`);
  return { maxExpressId: published };
}

function start(modelId: string | null, isStale: (() => boolean) | undefined,
  hydrate: (signal: AbortSignal) => Promise<IfcDataStore | null>): void {
  const state = useViewerStore.getState();
  const model = modelId ? state.models.get(modelId) : undefined;
  if (!model || !modelId) {
    console.warn('[Server properties] Cannot hydrate without a registered model', modelId);
    return;
  }
  const previousRun = state.serverPropertiesRuns.get(modelId) ?? IDLE_RUN;
  const owner: ServerPropertiesOwner = { model, isStale };
  const firstHydration = !owner.model.ifcDataStore;
  // The store this run is committing; the commit's own notification must keep ownership.
  let committing: IfcDataStore | null = null;
  const ownsModel = () => {
    const current = useViewerStore.getState().models.get(modelId);
    // The finalizer preserves these identities. Another properties/source writer
    // means replacement: its store must not be overwritten by this older poll.
    // Processed models have no sourceFile and can share a hash across servers.
    return !owner.isStale?.() && current !== undefined && current.loadState !== 'error' &&
      current.sourceFile === owner.model.sourceFile &&
      (current.ifcDataStore === owner.model.ifcDataStore || current.ifcDataStore === committing) &&
      current.processedModel?.sha256 === owner.model.processedModel?.sha256 &&
      current.processedModel?.serverUrl === owner.model.processedModel?.serverUrl;
  };
  const write = (run: ServerPropertiesRun) => useViewerStore.getState().setServerPropertiesRun(modelId, run);
  const slot = createRunSlot<void, never, ServerPropertiesOwner, string>({
    read: () => {
      const run = useViewerStore.getState().serverPropertiesRuns.get(modelId) ?? IDLE_RUN;
      return run.kind === 'running' && run.owner !== owner ? IDLE_RUN : run;
    },
    write,
    subscribe: listener => {
      const supersession = watchLoadSupersession('primary');
      const supersede = () => write(IDLE_RUN);
      supersession.signal.addEventListener('abort', supersede, { once: true });
      const stop = useViewerStore.subscribe(() => {
        const run = useViewerStore.getState().serverPropertiesRuns.get(modelId);
        if (run?.kind === 'running' && run.owner === owner && !ownsModel()) write(IDLE_RUN);
        listener();
      });
      return () => {
        stop(); supersession.stop();
        supersession.signal.removeEventListener('abort', supersede);
      };
    },
  }, { begin: () => {
    const { phase, message } = loadPhase('serverProperties');
    return { kind: 'load', title: 'activityTray.job.load', phase, phaseMessage: message };
  } });
  void slot.run(owner, async lease => {
    let ownershipMayHaveChanged = false;
    try {
      const dataStore = await hydrate(lease.signal);
      // Deliberate: no data model (404, or still pending after polling) is an optional
      // response, not a failure (#9538). The model stays read-only without a store
      // (`model-unavailable`), and a failed run here could never be retried.
      if (!dataStore) return;
      await waitForCompletion(modelId, lease.signal);
      // The loader registered this model from its meshes. The data model also holds entities
      // without geometry (storeys, spaces, types) whose ids can lie above every meshed one, so
      // the model's id range grows with the store that brings them. The registry has no
      // transaction: immediately synchronize the ownership bound even if settlement is rejected.
      withDeferredOverlayCapacity(() => {
        if (!lease.isCurrent() || !ownsModel()) return;
        const target = idRangeTarget(modelId, dataStore);
        let idRange: { maxExpressId: number };
        ownershipMayHaveChanged = true;
        try { idRange = publishIdRange(modelId, target, firstHydration); }
        catch (error) {
          if (!(error instanceof ModelRangeExtensionRefusedError)) throw error;
          ownershipMayHaveChanged = false;
          throw new Error(`Server properties ${firstHydration ? 'hydration' : 're-hydration'} refused: ${error.message}`, { cause: error });
        }
        // Ownership is permanent even if extension/warning supersedes the lease.
        // Commit the hydrated store only if settlement still owns this model.
        const accepted = lease.isCurrent() && ownsModel();
        // Only a registered model's bound moves without a commit (the `else if`). An unregistered
        // primary owns no range; the refresher discards against its committed source and bound.
        if (accepted) {
          committing = dataStore;
          useViewerStore.getState().updateModel(modelId, { ifcDataStore: dataStore, ...idRange });
          if (useViewerStore.getState().models.get(modelId)?.hasOverlayCapacity === false) {
            console.warn(`[Server properties] Model ${modelId}: no id is left for edits in its safe range`);
          }
        } else if (federationRegistry.hasModel(modelId)) {
          useViewerStore.getState().updateModel(modelId, idRange);
        }
      });
      // Settlement follows deferred refreshers too: any post-extension error
      // must fail this run, rather than restore permission against stale data.
      lease.succeed();
    } catch (error) {
      if (ownershipMayHaveChanged || firstHydration || isAbortError(error)) throw error;
      console.warn('[Server properties] Refresh failed; previous properties remain available', error);
      // A running record cannot be restored: that older lease has been superseded.
      // Idle preserves loaded-store permission without forging a successful run.
      lease.fail(error instanceof Error ? error.message : String(error), {
        record: previousRun.kind === 'running' ? IDLE_RUN : previousRun,
      });
    }
  }, { scopeIsCurrent: ownsModel, toError: error => {
    console.warn('[Server properties] Optional hydration failed; geometry remains available', error);
    return error instanceof Error ? error.message : String(error);
  } });
}

export const serverModelProperties = {
  start,
  cancel: (modelId: string | null) => {
    if (modelId) useViewerStore.getState().setServerPropertiesRun(modelId, IDLE_RUN);
  },
};
/** Store-owned runs survive unmount/remount of every component using this facade. */
export function useServerModelProperties() { return serverModelProperties; }
