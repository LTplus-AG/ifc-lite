/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { watchLoadSupersession } from '@/hooks/modelLoadCanceller';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { worldwideAnchorDeclaration, watchWorldwideContextPlacement } from './worldwide-context-lifetime';
import { captureSiteContextAnchorInputs } from './site-context-anchor';
import { useViewerStore } from '@/store';
import type { SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import { buildWorldwideLayerFile, type WorldwideContextPlanResult, type WorldwideLayer } from './worldwide-context-plan';

export async function loadWorldwideContext(
  modelId: string,
  plan: WorldwideContextPlanResult,
  radius: SiteContextRadius,
  layers: readonly WorldwideLayer[],
  massing: FootprintMassingMode,
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>,
  removeModel: (modelId: string) => void,
): Promise<void> {
  const start = captureSiteContextAnchorInputs(modelId);
  const declaration = worldwideAnchorDeclaration(modelId);
  if (start.placement !== plan.placementKey || !start.geometry || !declaration || !layers.length) return;
  const store = useViewerStore.getState;
  const referenceId = findReferenceSpatialModel()?.modelId ?? modelId;
  const run = new AbortController();
  const supersession = watchLoadSupersession('primary');
  const cancel = () => run.abort();
  supersession.signal.addEventListener('abort', cancel, { once: true });
  const isCurrent = () => store().siteContextAbort === run && !run.signal.aborted;
  store().beginSiteContextRequest({
    anchorModelId: modelId, centre: { x: plan.lon, y: plan.lat, crs: 'EPSG:4326' }, radius,
    categories: layers.map(layer => layer.kind), imagery: false, startedAt: Date.now(),
  }, run);
  const unsubscribe = useViewerStore.subscribe((state, previous) => {
    if (state.siteContextAbort !== run) {
      run.abort();
    } else if (state.models.get(modelId)?.ifcDataStore !== start.data || !state.models.has(modelId)
      || state.georefMutations.get(modelId) !== start.mutations.get(modelId)
      || state.georefMutations.get(referenceId) !== start.mutations.get(referenceId) || state.anchorModelIdOverride !== start.override
      || (state.models.get(modelId)?.spatialReference !== previous.models.get(modelId)?.spatialReference
        && JSON.stringify(state.models.get(modelId)?.spatialReference) !== JSON.stringify(previous.models.get(modelId)?.spatialReference))) {
      run.abort();
    }
  });
  try {
    for (const layer of layers) {
      if (!isCurrent()) break;
      let failure = '';
      try {
        const file = buildWorldwideLayerFile(layer, plan.crs, massing, plan.projectedCenter);
        const added = await addModel(file, {
          siteContextArrival: { run, anchorModelId: modelId, isCurrent, wholeCategory: true },
          onError: message => { failure = message; },
          retryOperation: null,
        });
        if (!isCurrent()) {
          if (added && store().siteContextCategories[layer.kind]?.modelId !== added) removeModel(added);
          break;
        }
        if (added && store().siteContextCategories[layer.kind]?.modelId === added) {
          store().updateSiteContextModel(added, { worldwideAnchor: { modelId, declaration } });
          watchWorldwideContextPlacement();
          continue;
        }
        failure ||= 'The source could not be loaded at this location.';
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      if (isCurrent()) store().setSiteContextCategory(run, layer.kind, {
        status: 'error', issues: [{ code: 'site-context-load-failed', severity: 'error', message: failure }],
      });
    }
  } finally {
    unsubscribe();
    supersession.signal.removeEventListener('abort', cancel);
    supersession.stop();
    if (run.signal.aborted) store().settleAbortedSiteContextRun(run);
    else store().finishSiteContextRequest(run, null);
  }
}
