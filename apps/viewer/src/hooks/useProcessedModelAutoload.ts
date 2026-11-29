/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loads the processed-model requests filed in `@/lib/processed-model`, and
 * files one itself from `?processed=<sha256>&bytes=<source size>&name=<file name>`.
 *
 * For a host that keeps the IFC on its own server: the source file never
 * reaches this browser. The viewer asks the processing server (the request's
 * own, else the runtime URL, else `VITE_IFC_SERVER_URL`; any may be a same-origin path) to replay
 * the result stored under that hash. `bytes` and `name` are for display and for
 * choosing the streamed or one-shot route; only the hash selects what is opened.
 *
 * The hash is attacker-controllable like any query parameter, and it selects a
 * stored result without granting access to it. Whether this user may read the
 * result is decided by whatever serves the server URL (its token or the proxy
 * in front of it), on every request.
 */

import { useEffect, useRef } from 'react';
import { useIfcLoader } from './useIfcLoader.js';
import { watchLoadSupersession } from './modelLoadCanceller.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useWebGpuOpenGuard } from './useWebGpuOpenGuard';
import { showLoadError } from '@/lib/analytics';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { markLoadIntent } from '@/lib/load-intent';
import { normalizeProcessedModelHash, processedModelSize } from '@ifc-lite/server-client';
import { isFederationRequest, onProcessedModelRequest, processedModelId, openProcessedModelFromUrl, startViewOf, startViewScope, takeProcessedModelRequest, type ProcessedModelRequest, type StartViewScope } from '@/lib/processed-model';
import { applyStartView, reportStartView, type StartViewOutcome } from '@/lib/host-view/host-view-bridge';

/** The model `?processed=` names, `'malformed'` when the hash is not one, `null` when the parameter is absent. */
export function processedModelFromQuery(search: string): ProcessedModelRequest | 'malformed' | null {
  const params = new URLSearchParams(search);
  const raw = params.get('processed');
  if (raw === null) return null;
  const sha256 = normalizeProcessedModelHash(raw);
  if (sha256 === null) return 'malformed';
  const bytes = params.get('bytes') ?? '';
  return { sha256, bytes: processedModelSize(/^\d+$/.test(bytes) ? Number(bytes) : 0), name: params.get('name') ?? '' }; // digits only: no hex, exponent or padding
}

/** Counts requests taken; a federation whose chunk arrives after a newer request was taken must not start. */
let requestsTaken = 0;

export function useProcessedModelAutoload(): void {
  const { loadFile, loadProcessedModel } = useIfcLoader();
  const { addProcessedModel } = useIfcFederation(loadFile, loadProcessedModel);
  const { webgpu, guard: guardWebGpu } = useWebGpuOpenGuard();
  const { t } = useTranslation();
  // Navigation may change the query while the adapter probe is pending. Keep what this mount asked for.
  const queryRef = useRef<ReturnType<typeof processedModelFromQuery> | undefined>(undefined);
  if (queryRef.current === undefined) queryRef.current = processedModelFromQuery(window.location.search);

  useEffect(() => {
    // Wait for the async adapter probe, as `?model=` does, so the guard gets a definitive answer.
    if (webgpu.checking) return;
    const query = queryRef.current;
    queryRef.current = null; // the URL is read once per mount
    if (query && openProcessedModelFromUrl(query) === 'malformed') {
      const { setError, setLastLoadRetry } = useViewerStore.getState();
      showLoadError(setError, setLastLoadRetry, t('viewportLighting.container.processedModelAutoload.malformedLink'), 'processed_model_malformed', null);
    }
    const loadWaiting = () => {
      const request = takeProcessedModelRequest();
      if (!request) return;
      const taken = ++requestsTaken;
      const view = startViewOf(request);
      // The configuration's saved view, once this request's models loaded; never after a newer request.
      // What the view applies to: exactly this request's models, no newer request (startViewScope). Read now
      // and again once the models settled; a partial federation gets the view on the slots that loaded.
      const scope = (): StartViewScope => taken === requestsTaken ? startViewScope(request, useViewerStore.getState().models.values()) : { state: 'none' };
      // Every configured view ends in exactly one reported outcome: applied (complete or partial), dropped or failed.
      let settled = !view;
      const endStartView = (outcome: StartViewOutcome) => { if (!settled) { settled = true; reportStartView(outcome); } };
      const showStartView = () => {
        if (settled || !view) return;
        if (scope().state === 'none') { endStartView({ state: 'dropped' }); return; }
        settled = true;
        void applyStartView(view, scope);
      };
      const startViewFailed = (error: unknown) => endStartView({ state: 'failed', error: error instanceof Error ? error.message : String(error) });
      const attempt = () => {
        markLoadIntent();
        // Replay-safe (a request, no user gesture): Retry on the unsupported card may re-run it.
        if (!guardWebGpu(attempt, { replay: 'free' })) return;
        // A stable id, like a federation's slot ids: a saved view names the model by it and finds it again on reopen.
        if (!isFederationRequest(request)) { void loadProcessedModel(request, { kind: 'primary', modelId: processedModelId(request.sha256) }).then(() => {
          // The loader records a failed load on the model and resolves: that is a failed start view, never a complete one.
          const record = useViewerStore.getState().models.get(processedModelId(request.sha256));
          if (taken === requestsTaken && record?.loadState === 'error') startViewFailed(new Error(record.loadError ?? 'the model did not load'));
          else showStartView();
        }, startViewFailed); return; }
        // Its own chunk: only a host that configures a federation needs it. A newer request or primary load
        // (a file the user opens) that started while it loads wins: the federation then never starts.
        const newer = watchLoadSupersession('primary');
        void import('./ingest/processedFederationLoad.js').then(({ loadProcessedFederation }) => { newer.stop(); return taken !== requestsTaken || newer.signal.aborted ? null : loadProcessedFederation(request, {
          openPrimary: (model, modelId, options) => loadProcessedModel(model, { kind: 'primary', modelId }, options),
          addSlot: addProcessedModel,
        }); }).then(outcome => {
          if (!outcome) { console.info(`[viewer config] Federation ${request.id} not opened: a newer model request replaced it`); endStartView({ state: 'dropped' }); return; }
          showStartView();
          if (outcome.failed.length || outcome.skipped.length) console.info(`[viewer config] Federation ${request.id}: ${outcome.loaded.length} loaded, ${outcome.failed.length} failed, ${outcome.skipped.length} not started`);
        }, (error: unknown) => { console.error(`[viewer config] Federation ${request.id} could not be opened`, error); startViewFailed(error); });
      };
      attempt();
    };
    loadWaiting(); // filed before this viewer mounted, or just now from the URL
    return onProcessedModelRequest(loadWaiting);
  }, [addProcessedModel, guardWebGpu, loadProcessedModel, t, webgpu.checking]);
}
