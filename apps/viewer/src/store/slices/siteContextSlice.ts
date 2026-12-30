/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Site context state: the request the user made ("Load site context"), how
 * each category of it is doing, and what every loaded site-context model
 * carries that the viewport and the metadata panel must show (attribution,
 * issues, the height assumption).
 *
 * Two lifetimes live here on purpose. A REQUEST belongs to the fetch the user
 * started: it has an abort handle and per-category progress, and a new
 * request replaces it. A MODEL record belongs to a loaded site-context model,
 * however it arrived (fetched here, or a GLB written by the CLI and dropped on
 * the viewer), and lives until that model is removed. The attribution line
 * reads the model records, never the request, so a dropped file is attributed
 * exactly like a fetched one.
 *
 * The fetch itself (worker, cache, loading each category through `loadFile`)
 * is `lib/site-context/site-context-fetch.ts`; this slice only records it.
 */

import type { StateCreator } from 'zustand';
import type { Attribution } from '@ifc-lite/geodata-ch';
import type { ContextSnapshot, GeodeticPlacementReceipt, SiteContextIssue, SiteContextLayerKind, SiteContextProgress } from '@ifc-lite/site-context';
import type { FootprintMassingMode } from '@/hooks/ingest/regionalContextClient';
import type { LayerRequest } from '@/lib/site-context/request-boxes';
import type { OwnedStreetscapePlan, StreetscapeFailure } from '@/lib/site-context/streetscape-plan';
import type { ContextVisualStyle } from '@/lib/site-context/context-lookdev';
import { defineSliceTeardown } from '../teardown.js';

export type SiteContextRadius = 100 | 200 | 300 | 500;
export const SITE_CONTEXT_RADII: readonly SiteContextRadius[] = [100, 200, 300, 500];
/** The categories the viewer can request. `buildings` arrives from the core when it is built; nothing here changes then. */
export const SITE_CONTEXT_CATEGORIES: readonly SiteContextLayerKind[] = ['terrain', 'parcel', 'buildings'];

/**
 * `idle` nothing asked or cancelled; `fetching` in flight; `done` complete;
 * `partial` loaded but the core says incomplete (see `issues`); `error`
 * nothing could be loaded for it.
 */
export type SiteContextCategoryStatus = 'idle' | 'fetching' | 'partial' | 'done' | 'error';

export interface SiteContextCategoryState {
  status: SiteContextCategoryStatus;
  /** The model this category loaded as, once it has. */
  modelId?: string;
  /** The model the loaded category was fetched around: one site context per scene, shown in every section. */
  anchorModelId?: string;
  /** The model the last attempt was for. A failed attempt leaves `anchorModelId` with the layer still in the scene. */
  requestedFor?: string;
  issues: SiteContextIssue[];
  /** Trailing entries in `issues` from a handled empty-area attempt belonging only to `requestedFor`. */
  requestIssueCount?: number;
  attribution: Attribution[];
}

/** The record a model's panel shows: errors and handled empty-area notices belong only to the model they were requested for. */
export function siteContextCategoryFor(record: SiteContextCategoryState | undefined, modelId: string): SiteContextCategoryState | undefined {
  if (!record) return undefined;
  if (record.status === 'error') return record.requestedFor !== modelId ? undefined : record;
  if (record.requestedFor !== undefined && record.requestedFor !== modelId) {
    if (record.status === 'idle' && !record.modelId && record.issues.length > 0) return undefined;
    if (record.requestIssueCount) {
      return { ...record, issues: record.issues.slice(0, Math.max(0, record.issues.length - record.requestIssueCount)) };
    }
  }
  return record;
}

export interface SiteContextRequest {
  /** The georeferenced model the context was fetched around. */
  anchorModelId: string;
  /** Easting/longitude first. Legacy Swiss requests use EPSG:2056. */
  centre: { x: number; y: number; crs?: string };
  radius: SiteContextRadius;
  categories: SiteContextLayerKind[];
  imagery: boolean;
  startedAt: number;
}

/** What the worldwide section offers to load. Kept here because that section is mounted again whenever the set of models changes. */
export interface WorldwideContextChoice {
  radius: SiteContextRadius;
  kinds: readonly ('terrain' | 'buildings')[];
  massing: FootprintMassingMode;
  /** Whether the 2D site plan is loaded too. */
  sitePlan: boolean;
}
const WORLDWIDE_CHOICE: WorldwideContextChoice = { radius: 100, kinds: ['terrain', 'buildings'], massing: 'estimated', sitePlan: true };

/** What the live run cost, for the panel and the record. */
export interface SiteContextRunStats {
  requests: number;
  bytes: number;
  cacheHits: number;
  elapsedMs: number;
}

/** Where a layer loaded from the worldwide section belongs, and what kind of source it came from. */
export interface WorldwideAnchor {
  modelId: string;
  declaration: string;
  radius: SiteContextRadius;
  /** What a measured layer was asked for. It moves with the model, also where the georeference stays. */
  request?: LayerRequest;
  /** The approximate worldwide source, rather than a measured one. */
  approximate: boolean;
  /** Set when the planned source failed or left gaps and this one was loaded instead. */
  standsIn?: true | 'whole-area';
  hasGaps?: true; // Only some of the area's buildings: a whole-area source replaces this layer next time.
}

/** What a loaded site-context model must show wherever it is shown. */
export interface SiteContextModelInfo {
  /** Explicit surface/vertical-operation identity; absence never authorizes masking. */
  terrainReplacement?: { compatibilityKey: string; sourceId: string };
  kind: SiteContextLayerKind;
  attribution: Attribution[];
  issues: SiteContextIssue[];
  complete: boolean;
  /** Revision-2 declarations, retained independently of geometry completeness. */
  snapshot?: { frame: ContextSnapshot['frame']; sources: ContextSnapshot['sources']; coverage: ContextSnapshot['layers'][number]['coverage'] };
  /** Frame origin [E, N, H]; legacy documents use EPSG:2056 / EPSG:5728. */
  origin: [number, number, number];
  /** Terrain only: the plan box `[minE, minN, maxE, maxN]` (EPSG:2056) the meshes' UVs span, for the aerial drape. */
  planBox?: [number, number, number, number];
  /**
   * Buildings only: the model's own building as found among the neighbours,
   * hidden at load so the model stands in its place (model-local express ids).
   */
  hiddenSubject?: { expressIds: number[]; name: string; /** The source gives no name: `name` is its record id. */ unnamed?: boolean; method: string; overlap?: number };
  /** The anchor states no vertical datum, so its heights were taken as LN02 (owner's rule). */
  heightAssumed?: boolean;
  /** Set once aerial imagery is draped on this (terrain) model. */
  imagery?: { attribution: Attribution; groundSampleDistance: number; /** The sharper drape on the chunks around the model. */ nearGroundSampleDistance?: number };
  /** Set while the overland flow hazard map (BAFU) is draped on this (terrain) model, over the imagery or alone. */
  hazard?: { attribution: Attribution; groundSampleDistance: number; nearGroundSampleDistance?: number };
  /** Independent survey/control geodetic placement receipt, when supplied. */
  placementReceipt?: GeodeticPlacementReceipt;
  /** True only for legacy Swiss (v1) site-context documents implicitly framed in EPSG:2056 / EPSG:5728. */
  legacySwiss?: boolean;
  /** Retire a live-derived layer when its project's declared location changes. */
  worldwideAnchor?: WorldwideAnchor;
  /** Panel-loaded Swiss layers: the position and area they were fetched for (see site-context-fetch.ts). */
  fetchedArea?: string;
}

/** What the Swiss section offers to load, kept here for the same reason as `WorldwideContextChoice`. */
export interface SwissContextChoice {
  radius: SiteContextRadius;
  categories: readonly SiteContextLayerKind[];
  imagery: boolean;
}
const SWISS_CHOICE: SwissContextChoice = { radius: 200, categories: ['terrain', 'parcel', 'buildings'], imagery: true };

/**
 * Run state belongs to one run. `siteContextAbort` is the run's identity: a
 * run writes only while it is still the current one (its controller is the
 * one in the slice), so a cancelled, replaced or detached run cannot touch a
 * newer run's state. `siteContextRequest` is the running request only, and
 * is cleared however the run ends (success, error, cancel, its anchor model
 * removed, all models cleared).
 */
export interface SiteContextSlice {
  /** The running request; `null` when no run is in progress. */
  siteContextRequest: SiteContextRequest | null;
  swissContextChoice: SwissContextChoice;
  worldwideContextChoice: WorldwideContextChoice;
  siteContextCategories: Partial<Record<SiteContextLayerKind, SiteContextCategoryState>>;
  siteContextProgress: SiteContextProgress | null;
  siteContextAbort: AbortController | null;
  siteContextStats: SiteContextRunStats | null;
  /** Request-level failures (coverage, network) that belong to no category. */
  siteContextError: string | null;
  /** The model the last run was for: its error and figures belong to that model's panel only. */
  siteContextRunModelId: string | null;
  siteContextModels: Map<string, SiteContextModelInfo>;
  siteContextVisualStyle: ContextVisualStyle;
  siteStreetscapePlan: OwnedStreetscapePlan | null;
  siteStreetscapeError: StreetscapeFailure | null;

  /** Start a request: every requested category is `fetching`, others are left out. Replaces (and aborts) a running one. */
  beginSiteContextRequest: (request: SiteContextRequest, abort: AbortController) => void;
  /** True while `run` is the current run: every write below from a run is ignored otherwise. */
  isSiteContextRunCurrent: (run: AbortController) => boolean;
  setSiteContextProgress: (run: AbortController, progress: SiteContextProgress | null) => void;
  setSiteContextCategory: (run: AbortController, kind: SiteContextLayerKind, patch: Partial<SiteContextCategoryState>) => void;
  /** The run ended (normally or not): categories still `fetching` become `error` with `reason`. */
  finishSiteContextRequest: (run: AbortController, stats: SiteContextRunStats | null, reason?: string) => void;
  /** User cancel of the current run: aborts the fetch; categories still `fetching` return to `idle`, finished ones stay. */
  abortSiteContextRequest: () => void;
  /** A run that saw its own abort settles, if it is still the current one; never touches a newer run. */
  settleAbortedSiteContextRun: (run: AbortController) => void;
  /** `run` is null for a load that failed before its run began. */
  setSiteContextError: (run: AbortController | null, modelId: string, message: string | null) => void;
  /** A site-context model arrived outside any fetch run (a dropped site-context GLB): its category points at it. */
  recordArrivedSiteContextCategory: (kind: SiteContextLayerKind, patch: Partial<SiteContextCategoryState>) => void;
  registerSiteContextModel: (modelId: string, info: SiteContextModelInfo) => void;
  updateSiteContextModel: (modelId: string, patch: Partial<SiteContextModelInfo>) => void;
  setStreetscapePlan: (run: AbortController, plan: OwnedStreetscapePlan) => void;
  /** The plan asked for could not be loaded. An earlier one of the same project does not stay beside the error; another project's does. */
  failStreetscapePlan: (run: AbortController, failure: StreetscapeFailure) => void;
  setSiteContextVisualStyle: (style: ContextVisualStyle) => void;
  setSwissContextChoice: (patch: Partial<SwissContextChoice>) => void;
  setWorldwideContextChoice: (patch: Partial<WorldwideContextChoice>) => void;
}

/** Map a finished category to its status: loaded and complete, loaded but incomplete, or nothing. */
export function categoryStatusOf(loaded: boolean, complete: boolean): SiteContextCategoryStatus {
  if (!loaded) return 'error';
  return complete ? 'done' : 'partial';
}

function settleFetching(
  categories: SiteContextSlice['siteContextCategories'],
  status: SiteContextCategoryStatus,
  issue?: SiteContextIssue,
): SiteContextSlice['siteContextCategories'] {
  const next: SiteContextSlice['siteContextCategories'] = {};
  for (const [kind, state] of Object.entries(categories) as Array<[SiteContextLayerKind, SiteContextCategoryState]>) {
    next[kind] = state.status === 'fetching'
      ? { ...state, status, issues: issue ? [...state.issues, issue] : state.issues }
      : state;
  }
  return next;
}

/** Restore the status and source details of any displayed category that survived cancellation. */
function cancelledRun(state: Pick<SiteContextSlice, 'siteContextCategories' | 'siteContextModels'>): Partial<SiteContextSlice> {
  const categories = settleFetching(state.siteContextCategories, 'idle');
  for (const [kind, category] of Object.entries(state.siteContextCategories) as Array<[SiteContextLayerKind, SiteContextCategoryState]>) {
    if (category.status !== 'fetching' || !category.modelId) continue;
    const displayed = state.siteContextModels.get(category.modelId);
    if (displayed) categories[kind] = {
      ...category, status: categoryStatusOf(true, displayed.complete), issues: displayed.issues, attribution: displayed.attribution,
    };
  }
  return {
    siteContextCategories: categories,
    siteContextRequest: null,
    siteContextProgress: null,
    siteContextAbort: null,
  };
}

const initialSiteContextState = () => ({
  siteContextRequest: null, swissContextChoice: SWISS_CHOICE, worldwideContextChoice: WORLDWIDE_CHOICE,
  siteContextCategories: {}, siteContextProgress: null, siteContextAbort: null, siteContextStats: null,
  siteContextError: null, siteContextRunModelId: null, siteContextModels: new Map<string, SiteContextModelInfo>(),
  siteContextVisualStyle: 'architectural-clay' as const, siteStreetscapePlan: null, siteStreetscapeError: null,
});

export const createSiteContextSlice: StateCreator<SiteContextSlice, [], [], SiteContextSlice> = (set, get) => ({
  ...initialSiteContextState(),

  beginSiteContextRequest: (request, abort) => {
    get().siteContextAbort?.abort();
    // A request changes only the kinds it asks for: the others keep their records (and their
    // models stay in the scene, #10481 review). A kind fetched again still points at its loaded
    // model until a new one arrives and replaces it.
    const categories: SiteContextSlice['siteContextCategories'] = settleFetching(get().siteContextCategories, 'idle');
    for (const kind of request.categories) {
      const loaded = get().siteContextCategories[kind];
      categories[kind] = { status: 'fetching', requestedFor: request.anchorModelId, issues: [], attribution: [], ...(loaded?.modelId ? { modelId: loaded.modelId, anchorModelId: loaded.anchorModelId } : {}) };
    }
    set({
      siteContextRequest: request,
      siteContextCategories: categories,
      siteContextProgress: null,
      siteContextAbort: abort,
      siteContextStats: null,
      siteContextError: null,
      siteContextRunModelId: request.anchorModelId,
      siteStreetscapeError: null,
    });
  },

  isSiteContextRunCurrent: (run) => get().siteContextAbort === run,

  setSiteContextProgress: (run, progress) => set((state) => (state.siteContextAbort === run ? { siteContextProgress: progress } : {})),

  setSiteContextCategory: (run, kind, patch) => set((state) => {
    if (state.siteContextAbort !== run) return {};
    const current = state.siteContextCategories[kind] ?? { status: 'idle', issues: [], attribution: [] };
    // Removing the layer's old model during the run resets its record, so the owner is stated again here.
    const next: SiteContextCategoryState = { ...current, requestedFor: state.siteContextRequest?.anchorModelId, ...patch };
    if (patch.requestIssueCount === undefined) delete next.requestIssueCount;
    return { siteContextCategories: { ...state.siteContextCategories, [kind]: next } };
  }),

  finishSiteContextRequest: (run, stats, reason) => set((state) => (state.siteContextAbort !== run ? {} : {
    siteContextCategories: settleFetching(
      state.siteContextCategories, 'error',
      reason ? { code: 'site-context-failed', severity: 'error', message: reason } : undefined,
    ),
    siteContextRequest: null,
    siteContextProgress: null,
    siteContextAbort: null,
    siteContextStats: stats,
  })),

  abortSiteContextRequest: () => {
    get().siteContextAbort?.abort();
    set(cancelledRun);
  },

  settleAbortedSiteContextRun: (run) => set((state) => (state.siteContextAbort === run ? cancelledRun(state) : {})),

  setSiteContextError: (run, modelId, message) => set((state) => (state.siteContextAbort === run ? {
    siteContextError: message,
    siteContextRunModelId: modelId,
    // The figures of another model's run do not become this one's.
    ...(state.siteContextRunModelId === modelId ? {} : { siteContextStats: null }),
  } : {})),

  recordArrivedSiteContextCategory: (kind, patch) => set((state) => {
    const current = state.siteContextCategories[kind] ?? { status: 'idle', issues: [], attribution: [] };
    const next: SiteContextCategoryState = { ...current, ...patch };
    if (patch.requestIssueCount === undefined) delete next.requestIssueCount;
    return { siteContextCategories: { ...state.siteContextCategories, [kind]: next } };
  }),

  registerSiteContextModel: (modelId, info) => set((state) => {
    const models = new Map(state.siteContextModels);
    models.set(modelId, info);
    return { siteContextModels: models };
  }),

  updateSiteContextModel: (modelId, patch) => set((state) => {
    const current = state.siteContextModels.get(modelId);
    if (!current) return {};
    const models = new Map(state.siteContextModels);
    models.set(modelId, { ...current, ...patch });
    return { siteContextModels: models };
  }),

  setStreetscapePlan: (run, plan) => set(state => state.siteContextAbort === run ? { siteStreetscapePlan: plan } : {}),

  failStreetscapePlan: (run, failure) => set(state => state.siteContextAbort === run
    ? { siteStreetscapePlan: state.siteStreetscapePlan?.modelId === failure.modelId ? null : state.siteStreetscapePlan, siteStreetscapeError: failure } : {}),

  setSiteContextVisualStyle: (style) => set({ siteContextVisualStyle: style }),

  setSwissContextChoice: (patch) => set((state) => ({ swissContextChoice: { ...state.swissContextChoice, ...patch } })),

  setWorldwideContextChoice: (patch) => set((state) => ({ worldwideContextChoice: { ...state.worldwideContextChoice, ...patch } })),
});

/**
 * Session reset drops the request and every model record (the models are gone
 * too). The abort handle is dropped, not called: a teardown is pure. The fetch
 * stops on its own, because it watches primary-load supersession.
 */
export const siteContextTeardown = defineSliceTeardown(
  'siteContextSlice',
  [
    'siteContextRequest', 'swissContextChoice', 'worldwideContextChoice', 'siteContextCategories', 'siteContextProgress', 'siteContextAbort',
    'siteContextStats', 'siteContextError', 'siteContextRunModelId', 'siteContextModels', 'siteContextVisualStyle', 'siteStreetscapePlan',
    'siteStreetscapeError',
  ],
  {
    'session-reset': initialSiteContextState,
    'model-removed': (scope, state) => {
      const categories = state.siteContextCategories ?? {};
      const stale = Object.entries(categories).filter(([, c]) => c?.modelId === scope.modelId);
      // Removing the model a run fetches around ends that run: the handle is dropped (a teardown
      // may not act), the run sees it is no longer current and aborts itself (site-context-fetch).
      const endsRun = state.siteContextRequest?.anchorModelId === scope.modelId;
      const dropsPlan = state.siteStreetscapePlan?.modelId === scope.modelId;
      const dropsPlanError = state.siteStreetscapeError?.modelId === scope.modelId;
      if (!state.siteContextModels?.has(scope.modelId) && stale.length === 0 && !endsRun && !dropsPlan && !dropsPlanError) return {};
      const models = new Map(state.siteContextModels);
      models.delete(scope.modelId);
      // A category that loaded as the removed model is no longer loaded: back to idle (#10481 review).
      let next = { ...categories };
      for (const [kind] of stale) next[kind as SiteContextLayerKind] = { status: 'idle', issues: [], attribution: [] };
      if (endsRun) next = settleFetching(next, 'idle');
      return {
        siteContextModels: models,
        siteContextCategories: next,
        ...(dropsPlan ? { siteStreetscapePlan: null } : {}),
        ...(dropsPlanError ? { siteStreetscapeError: null } : {}),
        ...(endsRun ? { siteContextRequest: null, siteContextProgress: null, siteContextAbort: null } : {}),
      };
    },
    'all-models-cleared': () => ({
      siteContextModels: new Map(), siteContextCategories: {}, siteStreetscapePlan: null, siteStreetscapeError: null, siteContextRequest: null, siteContextProgress: null, siteContextAbort: null,
      siteContextVisualStyle: 'architectural-clay',
    }),
  },
);

/** Model records whose model is still loaded and visible: what the attribution line shows. */
export function visibleSiteContextModels(
  records: ReadonlyMap<string, SiteContextModelInfo>,
  models: ReadonlyMap<string, { visible?: boolean }>,
): Array<[string, SiteContextModelInfo]> {
  return [...records].filter(([id]) => models.get(id)?.visible !== false && models.has(id));
}
