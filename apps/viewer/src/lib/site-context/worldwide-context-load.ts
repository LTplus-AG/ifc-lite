/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readStreetscapePlan } from '@/hooks/ingest/streetscapeContextClient';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { watchLoadSupersession } from '@/hooks/modelLoadCanceller';
import type { FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { worldwideAnchorDeclaration, watchWorldwideContextPlacement } from './worldwide-context-lifetime';
import { captureSiteContextAnchorInputs } from './site-context-anchor';
import { useViewerStore } from '@/store';
import type { SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import { boundsAroundWgs84, buildWorldwideLayerFile, type WorldwideContextPlanResult, type WorldwideLayer } from './worldwide-context-plan';

export async function loadWorldwideContext(
  modelId: string,
  plan: WorldwideContextPlanResult,
  radius: SiteContextRadius,
  layers: readonly WorldwideLayer[],
  massing: FootprintMassingMode,
  addModel: (file: File, options: FederationAddModelOptions) => Promise<string | null>,
  removeModel: (modelId: string) => void,
  includePlan = false,
): Promise<void> {
  const start = captureSiteContextAnchorInputs(modelId);
  const declaration = worldwideAnchorDeclaration(modelId);
  const wantsPlan = includePlan;
  if (start.placement !== plan.placementKey || !start.geometry || !declaration || (!layers.length && !wantsPlan)) return;
  const store = useViewerStore.getState;
  // The properties panel implicitly shows a lone model. Keep that same
  // selection when the first context layer turns it into a federation.
  const initial = store();
  if (initial.models.size === 1 && initial.models.has(modelId) && !initial.selectedModelId
    && initial.selectedEntityId === null && !initial.selectedEntities.length && initial.selectedMaterialId === null) {
    initial.setSelectedModelId(modelId);
  }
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
    categories: for (const layer of layers) {
      if (!isCurrent()) break;
      store().setSiteContextProgress(run, {
        stage: layer.kind === 'terrain' ? 'terrain-grid' : 'buildings',
        message: layer.kind === 'terrain' ? 'Loading terrain…' : 'Loading buildings…',
      });
      const failures: string[] = [];
      for (const choice of layer.fallback ? [layer, layer.fallback] : [layer]) {
        let failure = '';
        try {
          const file = buildWorldwideLayerFile(choice, plan.crs, massing, plan.projectedCenter);
          const added = await addModel(file, {
            siteContextArrival: { run, anchorModelId: modelId, isCurrent, wholeCategory: true },
            onError: message => { failure = message; },
            retryOperation: null,
          });
          if (!isCurrent()) {
            if (added && store().siteContextCategories[layer.kind]?.modelId !== added) removeModel(added);
            break categories;
          }
          if (added && store().siteContextCategories[layer.kind]?.modelId === added) {
            store().updateSiteContextModel(added, { worldwideAnchor: { modelId, declaration } });
            if (failures.length) {
              const previous = store().siteContextCategories[layer.kind]?.issues ?? [];
              store().setSiteContextCategory(run, layer.kind, { issues: [...previous, {
                code: 'site-context-fallback', severity: 'warning', message: `Loaded an alternate source. ${failures.join(' ')}`,
              }] });
            }
            watchWorldwideContextPlacement();
            continue categories;
          }
          failure ||= 'The source could not be loaded at this location.';
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
        }
        failures.push(failure);
        if (!isCurrent()) break categories;
      }
      if (isCurrent()) store().setSiteContextCategory(run, layer.kind, {
        status: 'error', issues: [{ code: 'site-context-load-failed', severity: 'error', message: failures.join(' ') }],
      });
    }
    if (wantsPlan && isCurrent()) {
      store().setSiteContextProgress(run, { stage: 'vegetation', message: 'Loading the site plan…' });
      const buildingModelId = store().siteContextCategories.buildings?.modelId;
      const building = buildingModelId ? store().siteContextModels.get(buildingModelId) : undefined;
      const coveredParentIds = building?.worldwideAnchor?.declaration === declaration
        ? [...(building.drawableBagParents ?? [])] : [];
      const sources = plan.streetscape.map(query => query.provider === 'bag' ? { ...query, coveredParentIds } : query);
      try {
        const streetPlan = await readStreetscapePlan({
          bounds: plan.bounds, sources, fallbackBounds: boundsAroundWgs84(plan.lon, plan.lat, Math.min(radius, 240)),
          fallbackLimitedRadius: radius > 240 ? 240 : undefined,
        }, AbortSignal.any([run.signal, AbortSignal.timeout(45_000)]));
        if (!isCurrent()) return;
        store().setStreetscapePlan(run, {
          ...streetPlan, modelId, declaration, radius,
          ...(coveredParentIds.length ? { buildingModelId } : {}),
        });
        watchWorldwideContextPlacement();
      } catch (error) {
        if (isCurrent()) store().setSiteContextError(run, error instanceof Error ? error.message : String(error));
      }
    }
  } finally {
    unsubscribe();
    supersession.signal.removeEventListener('abort', cancel);
    supersession.stop();
    if (run.signal.aborted) store().settleAbortedSiteContextRun(run);
    else store().finishSiteContextRequest(run, null);
  }
}
