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
import type { SiteContextCategoryMessage } from './site-context-job';
import { featureRefusal } from '../feature-refusals';
import { refusal, refusalFrom } from '../refusal';
import { viewerIssue } from './shown-issue';
import { siteContextFileName } from './site-context-glb';
import { siteContextModelName } from './site-context-model';
import { modelProjectedCentre } from './site-context-anchor';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { worldwideAnchorDeclaration } from './worldwide-context-lifetime';

export type SiteContextAddModel = (file: File, options: { name: string; siteContextArrival: SiteContextArrival; onError: (message: string) => void }) => Promise<string | null>;

export interface LoadSiteContextOptions {
  anchorModelId: string;
  centre: { x: number; y: number };
  radius: SiteContextRadius;
  categories: SiteContextLayerKind[];
  imagery: boolean;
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
function swissContextArea({ anchorModelId, centre, radius }: LoadSiteContextOptions): string | null {
  const declared = declaredPlacement(anchorModelId);
  return declared && JSON.stringify([anchorModelId, declared, centre.x.toFixed(1), centre.y.toFixed(1), radius]);
}

function declaredPlacement(anchorModelId: string): string | null {
  const own = worldwideAnchorDeclaration(anchorModelId);
  const reference = findReferenceSpatialModel()?.modelId;
  return own && JSON.stringify([own, reference ? worldwideAnchorDeclaration(reference) : null]);
}

/** Editing shapes shifts the centre of a model a little; the area asked for still fits it. */
const MOVED_METRES = 1;

/** Tells whether the model has left the place it has now, by its georeference or by its geometry alone. */
function watchPlace(anchorModelId: string): () => boolean {
  const declared = declaredPlacement(anchorModelId);
  const from = modelProjectedCentre(anchorModelId);
  return () => {
    if (declaredPlacement(anchorModelId) !== declared) return true;
    const now = modelProjectedCentre(anchorModelId);
    return from && now ? Math.hypot(now[0] - from[0], now[1] - from[1], now[2] - from[2]) > MOVED_METRES : from !== now;
  };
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
  const hasMoved = watchPlace(options.anchorModelId);
  const unsubscribe = useViewerStore.subscribe((state, previous) => {
    if (settled || abort.signal.aborted) return;
    // What is on its way belongs to the place the model had: once it moves, none of it may come in.
    const placed = state.models !== previous.models || state.georefMutations !== previous.georefMutations || state.anchorModelIdOverride !== previous.anchorModelIdOverride;
    if (state.siteContextAbort !== abort || (placed && hasMoved())) abort.abort();
  });
  const started = performance.now();
  const fetchedArea = swissContextArea(options);
  const drape = options.drapeImagery
    ?? (async (modelId: string, signal: AbortSignal) => (await import('./site-context-imagery')).drapeSiteContextTerrain(modelId, { imagery: true }, signal));

  // This run's identity is its controller: it writes only while it is the current run, so a
  // cancelled, replaced or detached run never touches a newer run's state (#10481 review).
  const current = (): boolean => !abort.signal.aborted && store().isSiteContextRunCurrent(abort);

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
    const stats = await buildSiteContextInWorker(
      { centre: options.centre, radius: options.radius, categories: options.categories, ...(options.subject ? { subject: options.subject } : {}) },
      {
        onProgress: (progress) => { if (current()) store().setSiteContextProgress(abort, progress); },
        onCategory: (category) => { chain = chain.then(() => loadCategory(category)); },
      },
      abort.signal,
    );
    await chain;
    settled = true;
    if (abort.signal.aborted) store().settleAbortedSiteContextRun(abort);
    else store().finishSiteContextRequest(abort, { ...stats, elapsedMs: performance.now() - started });
  } catch (error) {
    await chain;
    settled = true;
    if (isAbort(error) || abort.signal.aborted) {
      // Settles only this run, and only if it is still the current one: never the run after it.
      store().settleAbortedSiteContextRun(abort);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const stats = error instanceof SiteContextBuildError && error.stats ? { ...error.stats, elapsedMs: performance.now() - started } : null;
    store().setSiteContextError(abort, options.anchorModelId, message);
    store().finishSiteContextRequest(abort, stats, message);
  } finally {
    unsubscribe();
    supersession.signal.removeEventListener('abort', onSuperseded);
    supersession.stop();
  }
}
