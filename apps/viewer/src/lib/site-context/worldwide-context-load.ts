/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { FOOTPRINT_PREVIEW_ADAPTER_ID } from '@ifc-lite/site-context';
import { resolve as translate } from '@/i18n/registry';
import { readStreetscapePlan } from '@/hooks/ingest/streetscapeContextClient';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { watchLoadSupersession } from '@/hooks/modelLoadCanceller';
import type { EmptyFootprintPreviewDetail, FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { isKeptLayer, worldwideAnchorDeclaration, watchWorldwideContextPlacement } from './worldwide-context-lifetime';
import { captureSiteContextAnchorInputs } from './site-context-anchor';
import { OVERTURE_BUILDINGS_EMPTY, OVERTURE_BUILDINGS_UNDERGROUND_ONLY } from './site-context-snapshot';
import { useViewerStore } from '@/store';
import type { SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import { endsAtLimit } from './request-boxes';
import { boundsAroundWgs84, buildWorldwideLayerFile, type WorldwideContextPlanResult, type WorldwideLayer } from './worldwide-context-plan';

/** Issue code recorded inline when source-heights mode omits 0/N footprints without triggering a global model failure. */
export const FOOTPRINT_SOURCE_HEIGHTS_EMPTY = 'footprint-source-heights-empty';

const INLINE_EMPTY_FOOTPRINT_CODES = new Set([
  FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
  OVERTURE_BUILDINGS_EMPTY,
  OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
]);

const RADIUS_CUT = {
  code: 'site-context-radius-cut', severity: 'warning' as const,
  message: 'The surroundings end at 180° longitude, 84° north or 80° south, so part of the chosen radius may be missing.',
};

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
  if (start.placement !== plan.placementKey || !start.geometry || !declaration || (!layers.length && !includePlan)) return;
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
  watchWorldwideContextPlacement();
  try {
    categories: for (const layer of layers) {
      if (!isCurrent()) break;
      store().setSiteContextProgress(run, {
        stage: layer.kind === 'terrain' ? 'terrain-grid' : 'buildings',
        message: layer.kind === 'terrain' ? 'Loading terrain…' : 'Loading buildings…',
      });
      const failures: string[] = [];
      // A measured layer that covers this area stays: a source that is down now is no reason to draw it less exactly.
      const keepsLayer = () => isKeptLayer(store().siteContextModels.get(store().siteContextCategories[layer.kind]?.modelId ?? '')?.worldwideAnchor,
        modelId, declaration, radius);
      if (layer.approximatePreview && keepsLayer()) failures.push('The detailed source is unavailable. The detailed layer already loaded stays.');
      else for (const choice of layer.fallback ? [layer, layer.fallback] : [layer]) {
        let failure = '';
        let emptyFootprints: EmptyFootprintPreviewDetail | null = null;
        const isFootprintChoice =
          choice.kind === 'buildings'
          && choice.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID;
        try {
          const file = buildWorldwideLayerFile(choice, plan.crs, massing, plan.projectedCenter);
          const added = await addModel(file, {
            siteContextArrival: {
              run, anchorModelId: modelId, isCurrent, wholeCategory: true,
              worldwideAnchor: { modelId, declaration, radius, approximate: choice.approximatePreview === true, ...(failures.length ? { standsIn: true } : {}) },
              ...(isFootprintChoice
                ? {
                  onEmptyFootprintPreview: (detail) => {
                    if (!isCurrent()) return false;
                    const reason = detail.reason ?? 'source-heights';
                    if (reason === 'source-heights' && massing !== 'source-heights') return false;
                    emptyFootprints = detail;
                    return true;
                  },
                }
                : {}),
            },
            onError: message => { failure = message; },
            retryOperation: null,
          });
          if (!isCurrent()) {
            if (added && store().siteContextCategories[layer.kind]?.modelId !== added) removeModel(added);
            break categories;
          }
          if (emptyFootprints) {
            const detail: EmptyFootprintPreviewDetail = emptyFootprints;
            const reason = detail.reason ?? 'source-heights';
            const prevModelId = store().siteContextCategories[layer.kind]?.modelId;
            const prevModel = prevModelId && store().models.has(prevModelId)
              ? store().siteContextModels.get(prevModelId)
              : undefined;
            const noticeIssue = reason === 'no-buildings'
              ? {
                code: OVERTURE_BUILDINGS_EMPTY,
                severity: 'info' as const,
                message: translate('siteContext.worldwide.noBuildingsInArea'),
              }
              : reason === 'underground-only'
                ? {
                  code: OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
                  severity: 'info' as const,
                  ...(typeof detail.undergroundCount === 'number' && detail.undergroundCount > 0
                    ? { count: detail.undergroundCount }
                    : {}),
                  message: typeof detail.undergroundCount === 'number' && detail.undergroundCount > 0
                    ? translate('siteContext.worldwide.undergroundBuildingsOnly', { count: detail.undergroundCount })
                    : detail.message,
                }
                : {
                  code: FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
                  severity: 'warning' as const,
                  message: detail.message,
                };
            // The preferred source failed before this fallback came back empty: say so, or the user only reads about footprints.
            const sourceFailures = failures.length
              ? [{ code: 'site-context-load-failed', severity: 'warning' as const, message: failures.join(' ') }]
              : [];
            if (prevModel && prevModelId) {
              const priorIssues = prevModel.issues.filter(issue => !INLINE_EMPTY_FOOTPRINT_CODES.has(issue.code));
              store().setSiteContextCategory(run, layer.kind, {
                status: prevModel.complete ? 'done' : 'partial',
                modelId: prevModelId,
                attribution: prevModel.attribution,
                issues: [...priorIssues, ...sourceFailures, noticeIssue],
                requestIssueCount: sourceFailures.length + 1,
              });
            } else {
              store().setSiteContextCategory(run, layer.kind, {
                status: 'idle',
                attribution: [...detail.attribution],
                issues: [...sourceFailures, noticeIssue],
                requestIssueCount: sourceFailures.length + 1,
              });
            }
            continue categories;
          }
          if (added && store().siteContextCategories[layer.kind]?.modelId === added) {
            const isCut = choice.bounds === plan.bounds && endsAtLimit(plan.bounds);
            if (failures.length || isCut) {
              const issues = [
                ...(failures.length ? [{ code: 'site-context-fallback', severity: 'warning' as const, message: failures.join(' ') }] : []),
                ...(isCut ? [RADIUS_CUT] : []),
                ...store().siteContextCategories[layer.kind]?.issues ?? [],
              ];
              store().setSiteContextCategory(run, layer.kind, { issues, ...(isCut ? { status: 'partial' as const } : {}) });
              // A cancelled load restores the category from here.
              store().updateSiteContextModel(added, { issues, ...(isCut ? { complete: false } : {}) });
            }
            continue categories;
          }
          failure ||= 'The source could not be loaded at this location.';
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
        }
        failures.push(failure);
        if (!isCurrent()) break categories;
        if (keepsLayer()) break;
      }
      if (isCurrent()) store().setSiteContextCategory(run, layer.kind, {
        status: 'error', issues: [{ code: 'site-context-load-failed', severity: 'error', message: failures.join(' ') },
          // The layer that stays in the scene keeps its known gaps.
          ...store().siteContextModels.get(store().siteContextCategories[layer.kind]?.modelId ?? '')?.issues ?? []],
      });
    }
    if (includePlan && isCurrent()) {
      store().setSiteContextProgress(run, { stage: 'vegetation', message: 'Loading the site plan…' });
      try {
        const streetPlan = await readStreetscapePlan({
          // Drawn around the exact site. This box stays in the browser; the services get the coarse ones.
          bounds: boundsAroundWgs84(plan.lon, plan.lat, radius),
          sources: plan.streetscape.queries, fallback: plan.streetscapeFallback,
        }, AbortSignal.any([run.signal, AbortSignal.timeout(45_000)]));
        if (!isCurrent()) return;
        store().setStreetscapePlan(run, { ...streetPlan, modelId, declaration, radius });
      } catch (error) {
        if (isCurrent()) store().failStreetscapePlan(run, { modelId, declaration, message: error instanceof Error ? error.message : String(error) });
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
