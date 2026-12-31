/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Load site context": run the build in its worker, load each category the
 * moment it arrives through the one load path (`addModel` → `loadFile`, the
 * same branch a dropped GLB takes), drape imagery on the terrain when asked,
 * and record everything in the site-context slice.
 *
 * Only ever started by a user click (owner's decision): nothing here runs on
 * model load. A primary load that replaces the scene aborts the run.
 */

import type { SiteContextLayerKind } from '@ifc-lite/site-context';
import { useViewerStore } from '@/store';
import { categoryStatusOf, type SiteContextRadius } from '@/store/slices/siteContextSlice';
import type { SiteContextArrival } from '@/hooks/modelLoadOptions';
import { watchLoadSupersession } from '@/hooks/modelLoadCanceller';
import { buildSiteContextInWorker, SiteContextBuildError } from './site-context-client';
import type { SiteContextCategoryMessage, SiteContextWorkerStats } from './site-context-job';
import { featureRefusal } from '../feature-refusals';
import { refusal, refusalFrom } from '../refusal';
import { viewerIssue } from './shown-issue';
import { siteContextFileName } from './site-context-glb';
import { siteContextModelName } from './site-context-model';
import { loadStreetscape } from './streetscape-load';
import type { StreetscapeWorkerRequest } from './streetscape-plan';
import { declaredPlacement, watchModelPlace } from './worldwide-context-lifetime';

export type SiteContextAddModel = (file: File, options: { name: string; siteContextArrival: SiteContextArrival; onError: (message: string) => void }) => Promise<string | null>;

export interface LoadSiteContextOptions {
  anchorModelId: string;
  centre: { x: number; y: number };
  radius: SiteContextRadius;
  categories: SiteContextLayerKind[];
  imagery: boolean;
  sitePlan?: StreetscapeWorkerRequest;
  /** The model's own building, for the buildings layer to mark (and the viewer to hide). */
  subject?: { egid?: string; footprint?: Array<Array<{ x: number; y: number }>> };
  addModel: SiteContextAddModel;
  /** Removes a model through the federation (`useIfc().removeModel`): a reloaded category replaces its previous model. */
  removeModel: (modelId: string) => void;
  /** Injected for tests; defaults to the SWISSIMAGE drape. */
  drapeImagery?: (modelId: string, signal: AbortSignal) => Promise<void>;
}

/**
 * The position and area a run asks for, or null where the model states no CRS id. The placement reference counts too:
 * it decides where a layer is drawn.
 */
function swissContextArea({ anchorModelId, centre, radius }: LoadSiteContextOptions, declared: string | null): string | null {
  return declared && JSON.stringify([anchorModelId, declared, centre.x.toFixed(1), centre.y.toFixed(1), radius]);
}

const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

export async function loadSiteContext(options: LoadSiteContextOptions): Promise<void> {
  const store = useViewerStore.getState;
  const abort = new AbortController();
  const supersession = watchLoadSupersession('primary');
  const onSuperseded = () => abort.abort();
  supersession.signal.addEventListener('abort', onSuperseded, { once: true });
  store().beginSiteContextRequest({
    anchorModelId: options.anchorModelId, centre: options.centre, radius: options.radius,
    categories: options.categories, imagery: options.imagery, startedAt: Date.now(),
  }, abort);
  // A run detached by the slice (its anchor model removed, all models cleared) is aborted
  // here, by the run itself: a teardown only drops the handle, since it may not act (#10481 review).
  let settled = false;
  const place = watchModelPlace(options.anchorModelId);
  const unsubscribe = useViewerStore.subscribe((state, previous) => {
    if (settled || abort.signal.aborted) return;
    // What is on its way belongs to the place the model had: once it moves, none of it may come in.
    if (state.siteContextAbort !== abort) abort.abort();
    else place.follow(state, previous, () => { if (!settled) abort.abort(); });
  });
  const started = performance.now();
  const declaration = declaredPlacement(options.anchorModelId);
  const fetchedArea = swissContextArea(options, declaration);
  const drape = options.drapeImagery
    ?? (async (modelId: string, signal: AbortSignal) => (await import('./site-context-imagery')).drapeSiteContextTerrain(modelId, { imagery: true }, signal));

  // This run's identity is its controller: it writes only while it is the current run, so a
  // cancelled, replaced or detached run never touches a newer run's state (#10481 review).
  const current = (): boolean => {
    if (abort.signal.aborted || !store().isSiteContextRunCurrent(abort)) return false;
    if (!settled && place.hasMoved()) abort.abort();
    return !abort.signal.aborted;
  };

  const drapeWhenAsked = async (kind: SiteContextLayerKind, modelId: string): Promise<void> => {
    if (kind !== 'terrain' || !options.imagery) return;
    try {
      await drape(modelId, abort.signal);
    } catch (error) {
      if (isAbort(error) || !current()) return;
      console.error('[site-context] imagery drape failed:', error);
      const terrain = store().siteContextCategories.terrain;
      store().setSiteContextCategory(abort, 'terrain', {
        // A layer kept because its reload was incomplete stays a failed reload.
        status: terrain?.status === 'error' ? 'error' : 'partial',
        issues: [...(terrain?.issues ?? []), viewerIssue('imagery-failed', 'warning', featureRefusal('site.imageryFailed', { reason: refusalFrom(error) }))],
      });
    }
  };

  const loadCategory = async (category: SiteContextCategoryMessage): Promise<void> => {
    if (!current()) return;
    const { kind } = category;
    store().setSiteContextCategory(abort, kind, { issues: category.issues, attribution: category.attribution });
    if (!category.hasGeometry) {
      store().setSiteContextCategory(abort, kind, { status: 'error' });
      return;
    }
    const loadedId = store().siteContextCategories[kind]?.modelId;
    const loaded = loadedId ? store().siteContextModels.get(loadedId) : undefined;
    if (!category.complete && loadedId && loaded?.complete && fetchedArea !== null && loaded.fetchedArea === fetchedArea) {
      // A source that stops partway is no reason to replace a complete layer by a part of it.
      store().setSiteContextCategory(abort, kind, {
        status: 'error', attribution: loaded.attribution,
        issues: [viewerIssue('site-context-load-failed', 'error', featureRefusal('site.completeKept')), ...category.issues, ...loaded.issues],
      });
      if (!loaded.imagery) await drapeWhenAsked(kind, loadedId);
      return;
    }
    // The shared load step (`adoptSiteContextModel`, on every path) replaces the earlier
    // model of this kind once the new one is in, and points the category at it; this run
    // only says which run the arrival belongs to (#10481 review).
    const file = new File([category.bytes.slice().buffer], siteContextFileName(kind));
    const siteContextArrival = { run: abort, anchorModelId: options.anchorModelId, isCurrent: current, ...(fetchedArea ? { fetchedArea } : {}) };
    let modelId: string | null;
    let reason = '';
    try {
      modelId = await options.addModel(file, { name: siteContextModelName(kind), siteContextArrival, onError: message => { reason = message; } });
    } catch (error) {
      // A load that throws fails this category only: the chain goes on to the next category and the
      // run still settles (an unhandled rejection here left the request running forever; #10481 review).
      console.error(`[site-context] loading the ${kind} failed:`, error);
      if (!current()) return;
      const kept = store().siteContextCategories[kind];
      store().setSiteContextCategory(abort, kind, {
        status: 'error',
        issues: [...(kept?.issues ?? []), viewerIssue('site-context-load-failed', 'error', featureRefusal('site.categoryFailed', { category: refusal(`siteContext.category.${kind}`), reason: refusalFrom(error) }))],
      });
      return;
    }
    if (!current()) {
      // The run ended while its model was being added: it was not adopted, so take it out again.
      if (modelId) options.removeModel(modelId);
      return;
    }
    if (!modelId) {
      // The new model did not load: the previous one of this kind (if any) stays, and the category says why.
      const kept = store().siteContextCategories[kind];
      const previous = [...store().siteContextModels].some(([, record]) => record.kind === kind);
      const category = refusal(`siteContext.category.${kind}`);
      store().setSiteContextCategory(abort, kind, {
        status: 'error',
        issues: [...(kept?.issues ?? []), viewerIssue('site-context-load-failed', 'error', reason
          ? featureRefusal(previous ? 'site.categoryKeptWhy' : 'site.categoryNotLoadedWhy', { category, reason })
          : featureRefusal(previous ? 'site.categoryKept' : 'site.categoryNotLoaded', { category }))],
      });
      return;
    }
    // Whether the layer was complete is this run's to say (the shared step has no run status).
    store().setSiteContextCategory(abort, kind, { status: categoryStatusOf(true, category.complete), modelId, anchorModelId: options.anchorModelId });
    await drapeWhenAsked(kind, modelId);
  };

  // Categories load one after another in arrival order, never interleaved.
  let chain: Promise<void> = Promise.resolve();
  try {
    let stats: SiteContextWorkerStats | null = null;
    let failure: string | undefined;
    try {
      if (options.categories.length) {
        stats = await buildSiteContextInWorker(
          { centre: options.centre, radius: options.radius, categories: options.categories, ...(options.subject ? { subject: options.subject } : {}) },
          {
            onProgress: (progress) => { if (current()) store().setSiteContextProgress(abort, progress); },
            onCategory: (category) => { chain = chain.then(() => loadCategory(category)); },
          },
          abort.signal,
        );
      }
      await chain;
    } catch (error) {
      await chain;
      if (isAbort(error)) abort.abort();
      else if (current()) {
        failure = error instanceof Error ? error.message : String(error);
        stats = error instanceof SiteContextBuildError ? error.stats : null;
        store().setSiteContextError(abort, options.anchorModelId, failure);
        // The plan may still take its time: what failed says so now, and keeps saying so if the plan is cancelled.
        for (const kind of options.categories) {
          const category = store().siteContextCategories[kind];
          if (category?.status !== 'fetching') continue;
          store().setSiteContextCategory(abort, kind, {
            status: 'error', issues: [...category.issues, { code: 'site-context-failed', severity: 'error', message: failure }],
          });
        }
      }
    }
    // The Swiss worker's counters cover only the Swiss services. A plan can load on its own,
    // even when the Swiss services failed or no Swiss categories were selected.
    const totals = stats && { ...stats, elapsedMs: performance.now() - started };
    if (current()) useViewerStore.setState({ siteContextStats: totals });
    if (options.sitePlan && declaration && fetchedArea && current()) {
      await loadStreetscape(abort, current, {
        modelId: options.anchorModelId, declaration, radius: options.radius, swissArea: fetchedArea,
      }, options.sitePlan);
    }
    settled = true;
    if (abort.signal.aborted) store().settleAbortedSiteContextRun(abort);
    else store().finishSiteContextRequest(abort, totals, failure);
  } finally {
    unsubscribe();
    supersession.signal.removeEventListener('abort', onSuperseded);
    supersession.stop();
  }
}
