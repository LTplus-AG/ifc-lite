/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { FOOTPRINT_PREVIEW_ADAPTER_ID, THREE_D_BAG_AREA_INCOMPLETE, type SiteContextIssue } from '@ifc-lite/site-context';
import { resolve as translate } from '@/i18n/registry';
import { readStreetscapePlan } from '@/hooks/ingest/streetscapeContextClient';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { watchLoadSupersession } from '@/hooks/modelLoadCanceller';
import type { EmptyFootprintPreviewDetail, FederationAddModelOptions } from '@/hooks/modelLoadOptions';
import { isKeptLayer, watchModelPlace, worldwideAnchorDeclaration, watchWorldwideContextPlacement } from './worldwide-context-lifetime';
import { drapeWorldwideTerrainForStyle } from './apply-lookdev-style';
import { captureSiteContextAnchorInputs } from './site-context-anchor';
import { useViewerStore } from '@/store';
import type { SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import { featureRefusal } from '@/lib/feature-refusals';
import { refusalFrom, type Refusal } from '@/lib/refusal';
import {
  FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
  OVERTURE_BUILDINGS_EMPTY,
  OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
} from './site-context-snapshot';
import { viewerIssue } from './shown-issue';
import { endsAtLimit } from './request-boxes';
import { boundsAroundWgs84, buildWorldwideLayerFile, layerRequest, type WorldwideContextPlanResult, type WorldwideLayer } from './worldwide-context-plan';

const INLINE_EMPTY_FOOTPRINT_CODES = new Set([
  FOOTPRINT_SOURCE_HEIGHTS_EMPTY,
  OVERTURE_BUILDINGS_EMPTY,
  OVERTURE_BUILDINGS_UNDERGROUND_ONLY,
]);

const RADIUS_CUT = viewerIssue('site-context-radius-cut', 'warning', featureRefusal('site.radiusCut'));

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
  const place = watchModelPlace(modelId);
  const isCurrent = () => {
    if (store().siteContextAbort !== run || run.signal.aborted) return false;
    if (place.hasMoved()) run.abort();
    return !run.signal.aborted;
  };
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
    } else {
      place.follow(state, previous, () => { if (store().siteContextAbort === run) run.abort(); });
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
      const failures: Refusal[] = [];
      /** What an incomplete layer lacked that was left out for the loaded one. */
      let declinedGaps: readonly SiteContextIssue[] = [];
      // A measured layer that covers this area stays: a source that is down now is no reason to draw it less exactly.
      const loadedLayer = () => store().siteContextModels.get(store().siteContextCategories[layer.kind]?.modelId ?? '');
      const keepsLayer = () => isKeptLayer(loadedLayer()?.worldwideAnchor, modelId, declaration, plan.area);
      if (layer.approximatePreview && keepsLayer()) failures.push(featureRefusal('site.detailedKept'));
      const attempts = layer.fallback ? [layer, layer.fallback] : [layer];
      let hasGaps: true | undefined;
      let emptyFootprints: EmptyFootprintPreviewDetail | null = null;
      if (!failures.length) for (const choice of attempts) {
        let failure: Refusal | null = null;
        const standsInWhole = choice === layer.fallback && hasGaps === true;
        // The panel offers no choice of heights for buildings that stand in, so one made at another site must not apply.
        const heights = choice === layer.fallback ? 'estimated' : massing;
        const isFootprintChoice =
          choice.kind === 'buildings'
          && choice.dataset.adapterId === FOOTPRINT_PREVIEW_ADAPTER_ID;
        try {
          const file = buildWorldwideLayerFile(choice, plan.crs, heights, plan.projectedCenter);
          const added = await addModel(file, {
            siteContextArrival: {
              run, anchorModelId: modelId, isCurrent, wholeCategory: true,
              worldwideAnchor: {
                modelId, declaration, radius, ...layerRequest(choice, plan.area),
                approximate: choice.approximatePreview === true,
                ...(choice === layer.fallback && failures.length
                  ? { standsIn: standsInWhole ? 'whole-area' as const : true as const }
                  : {}),
                ...(choice === attempts[2] ? { hasGaps } : {}),
              },
              // A source that stops partway is no reason to replace a complete layer by a part of it.
              onIncompleteLayer: gaps => {
                if (!isCurrent() || !loadedLayer()?.complete || !keepsLayer()) return false;
                declinedGaps = gaps;
                failure = featureRefusal('site.completeKept');
                return true;
              },
              ...(isFootprintChoice
                ? {
                  onEmptyFootprintPreview: (detail) => {
                    if (!isCurrent()) return false;
                    const reason = detail.reason ?? 'source-heights';
                    if (reason === 'source-heights' && heights !== 'source-heights') return false;
                    emptyFootprints = detail;
                    return true;
                  },
                }
                : {}),
            },
            onError: message => { failure = message ? { reason: message } : null; },
            retryOperation: null,
          });
          if (!isCurrent()) {
            if (added && store().siteContextCategories[layer.kind]?.modelId !== added) removeModel(added);
            break categories;
          }
          // An empty stand-in leaves the partial 3DBAG retry in play. Only show the notice if nothing loads.
          if (isFootprintChoice && emptyFootprints) continue;
          if (added && store().siteContextCategories[layer.kind]?.modelId === added) {
            // A style click drapes only what is loaded; the terrain that arrives after it needs its images too.
            if (layer.kind === 'terrain') void drapeWorldwideTerrainForStyle(added);
            const isCut = choice.bounds === plan.bounds && endsAtLimit(plan.bounds);
            if (failures.length || isCut) {
              const issues = [
                ...(failures.length ? [viewerIssue('site-context-fallback', 'warning', ...failures)] : []),
                ...(isCut ? [RADIUS_CUT] : []),
                ...store().siteContextCategories[layer.kind]?.issues ?? [],
              ];
              store().setSiteContextCategory(run, layer.kind, { issues, ...(isCut ? { status: 'partial' as const } : {}) });
              // A cancelled load restores the category from here.
              store().updateSiteContextModel(added, { issues, ...(isCut ? { complete: false } : {}) });
            }
            continue categories;
          }
          failure ??= featureRefusal('site.sourceFailed');
        } catch (error) {
          failure = refusalFrom(error);
        }
        failures.push(failure);
        // If nothing can stand in, some detailed buildings are better than none.
        if (choice === layer && layer.fallback && failure.reason.includes(THREE_D_BAG_AREA_INCOMPLETE)) {
          hasGaps = true;
          attempts.push({ ...layer, fallback: undefined });
        }
        if (!isCurrent()) break categories;
        if (keepsLayer()) break;
      }
      if (!isCurrent()) break;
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
              count: detail.unplacedCount,
            };
        // The preferred source failed before this fallback came back empty: say so, or the user only reads about footprints.
        const sourceFailures = failures.length
          ? [viewerIssue('site-context-load-failed', 'warning', ...failures)]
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
      store().setSiteContextCategory(run, layer.kind, {
        status: 'error', issues: [viewerIssue('site-context-load-failed', 'error', ...failures), ...declinedGaps,
          // The layer that stays in the scene keeps its known gaps.
          ...loadedLayer()?.issues ?? []],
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
