/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { create } from 'zustand';
import { useViewerStore } from '@/store';
import { resolve as translate } from '@/i18n/registry';
import { analysisStampFrom, isAnalysisStale, type AnalysisStamp } from '@/hooks/useAnalysisStaleness';
import { oneShotWorkerRun } from '../workers/one-shot-worker';
import { collectSources } from './geometry';
import { modelFingerprint } from './library';
import { useAnalysisHost } from './host';
import { optimise, ready } from './engine';
import type { ContextSettings, ContextView, Coverage, Snapshot } from './surroundings-types';
import { sameLocation } from './surroundings';
import { workerCrash, workerMessageError, type Job, type Preview, type Update } from './run';
import type { Study, StudyOptions, Surface, Weather } from './types';

interface Session {
  tab: 'setup'|'results'|'panels';
  study: Study|null;
  compare: Study|null;
  stamp: AnalysisStamp|null;
  weather: { data: Weather; hash: string; site: string } | null;
  error: string;
  busy: boolean;
  progress: number;
  preview: Preview[]|null;
  snapshot: Snapshot|null;
  snapshotFrame: string|null;
  view: ContextView|null;
  revise: ((settings:ContextSettings)=>void)|null;
  begin: ((keys:string[])=>void)|null;
  panels: boolean;
  selectionRevision: number;
  cell: number|null;
  pick: { x: number; y: number } | null;
}
const defaults: Session = {
  tab: 'setup', study: null, compare: null, stamp: null, weather: null, snapshot: null, snapshotFrame: null, view: null, revise: null,
  error: '', busy: false, progress: 0, preview: null, begin: null, panels: false, selectionRevision: 0, cell: null, pick: null,
};
export const useAnalysis = create<Session>(() => defaults);
// Cell-only changes (keyboard navigation, dismissal, study replacement)
// must not reuse the previous pointer location.
export function patch(changes: Partial<Session>) {
  useAnalysis.setState(state => 'cell' in changes
    ? { pick: null, ...changes, selectionRevision: state.selectionRevision + 1 }
    : changes);
}
export const current = useAnalysis.getState;
/** An empty error would show nothing. */
export const fail = (e: unknown) => patch({ error: (e instanceof Error ? e.message : String(e)) || 'The solar study failed without a reason.' });
export function showMap(showing: boolean) {
  if (showing) useViewerStore.getState().setSolarPlaying(false);
  useAnalysisHost.setState({ showing });
}
export function updateStudy(changes: Partial<Study>) {
  const study = current().study;
  if (study) patch({ study: { ...study, ...changes }, error: '', cell: null });
}
export function display(study: Study, stamp: AnalysisStamp | null) {
  cancel();
  present(study, stamp);
}
/** Keeps the error: one that came since this study was asked for is about something else. */
function present(study: Study, stamp: AnalysisStamp | null) {
  patch({ study, stamp, tab: 'results', panels: false, compare: null, cell: null });
  showMap(!!stamp);
}
let running: AbortController | null = null;
export function cancel() {
  running?.abort();
  running = null;
  patch({ busy: false, view: null, revise: null, preview: null, begin: null, progress: 0 });
}
let requests = 0;
/**
 * Start replacing what the panel shows: an open, a comparison, a new calculation or Clear. The
 * returned function tells whether this is still the latest of them. It is counted here and not in
 * the panel, which can close and open again while a study loads.
 */
export function supersede(): () => boolean {
  const request = ++requests;
  return () => request === requests;
}
export function clearStudy() {
  supersede();
  cancel();
  showMap(false);
  patch(defaults);
}

export function studyParticipants(
  models: ReturnType<typeof useViewerStore.getState>['models'],
  selected: string[],
  siteContextModels?: ReadonlyMap<string, unknown>,
) {
  const ids = (selected.length ? [...new Set(selected)] : [...models.keys()])
    .filter(id => !siteContextModels?.has(id));
  return { ids, names: ids.map(id => models.get(id)?.name ?? id) };
}

type SolarStampState = Pick<
  ReturnType<typeof useViewerStore.getState>,
  'mutationVersion' | 'geometryContentVersion' | 'models' | 'modelPlacement' | 'siteContextModels'
>;

function solarModelsOf(state: Pick<SolarStampState, 'models' | 'siteContextModels'>) {
  if (!state.siteContextModels.size) return state.models;
  const filtered = new Map(state.models);
  for (const id of state.siteContextModels.keys()) filtered.delete(id);
  return filtered;
}

/** Capture a placement-aware stamp for Solar Analysis excluding visual site-context layers. */
export function captureSolarStamp(state: SolarStampState = useViewerStore.getState()): AnalysisStamp {
  return analysisStampFrom({ ...state, models: solarModelsOf(state) }, true);
}

/** Check Solar Analysis staleness ignoring additions or removals of site-context layers. */
export function isSolarStampStale(stamp: AnalysisStamp | null, state: SolarStampState = useViewerStore.getState()): boolean {
  return isAnalysisStale(stamp, { ...state, models: solarModelsOf(state) });
}

export async function prepare(options: StudyOptions, selected: number[], models: string[], hash: string, empty: string) {
  supersede();
  cancel();
  const { snapshot, weather: initialWeather } = current();
  if (!snapshot || !sameLocation(options.site,snapshot)) {
    patch({ error: translate('solarAnalysis.changes') });
    return;
  }
  let context: Coverage|undefined;
  const stamp = captureSolarStamp();
  const state = useViewerStore.getState();
  const { ids, names } = studyParticipants(state.models, models, state.siteContextModels);
  const controller = new AbortController();
  running = controller;
  const signal = controller.signal;
  const site = useAnalysisHost.getState().site;
  let reviewedSnapshot = snapshot;
  const valid = () => !signal.aborted && !isSolarStampStale(stamp, useViewerStore.getState()) &&
    useAnalysisHost.getState().site === site && current().weather === initialWeather &&
    current().snapshot === reviewedSnapshot;
  // Model maps also change as metadata and source hashes arrive. Only
  // invalidate for a change to the underlying analysis inputs.
  const invalidate = () => {
    if (signal.aborted || valid()) return;
    cancel();
    patch({ error: translate('solarAnalysis.changes') });
  };
  const stopModels = useViewerStore.subscribe((s, prev) => {
    if (s.models !== prev.models || s.siteContextModels !== prev.siteContextModels || s.modelPlacement !== prev.modelPlacement ||
        s.mutationVersion !== prev.mutationVersion || s.geometryContentVersion !== prev.geometryContentVersion) invalidate();
  });
  const stopSite = useAnalysisHost.subscribe(invalidate);
  const stopInputs = useAnalysis.subscribe((state, previous) => {
    if (state.weather !== previous.weather || state.snapshot !== previous.snapshot) invalidate();
  });
  patch({ busy: true, error: '', progress: 0 });
  try {
    if (options.weather) await ready();
    const sources = await collectSources(selected, signal, ids);
    signal.throwIfAborted();
    if (!sources.some(s => s.receiver)) throw new Error(empty);
    const job: Job = { sources, options, snapshot };
    let send: (keys: string[]) => void;
    let revise: (settings:ContextSettings) => void;
    const faces = await oneShotWorkerRun<Worker, Update, Surface[]>({
      createWorker: () => new Worker(new URL('../../workers/solar.worker.ts', import.meta.url), { type: 'module' }),
      signal, createStartError: e => e, createCrashError: workerCrash, createMessageError: workerMessageError,
      post(worker) {
        revise = settings => {
          if (!valid()) return;
          reviewedSnapshot = { ...snapshot, settings };
          patch({ snapshot: reviewedSnapshot, revise:null, begin:null });
          worker.postMessage({settings} satisfies Job);
        };
        send = keys => worker.postMessage({ keys } satisfies Job);
        worker.postMessage(job, sources.map(s => s.triangles.buffer as ArrayBuffer));
      },
      onMessage(data, { resolve, reject }) {
        if ('error' in data) reject(new Error(data.error));
        else if ('preview' in data) {
          if (!data.preview.length) return reject(new Error(empty));
          const { buildings, horizon, observerHeight } = data.view;
          const present = buildings.filter(b=>b.triangles.length);
          context = {
            snapshot:reviewedSnapshot, horizon, observerHeight, count:present.length,
            estimated:present.filter(b=>b.estimated).length, duplicates:buildings.filter(b=>b.duplicate).length,
          };
          patch({ preview: data.preview, view:data.view, revise, begin(keys) {
            if (!keys.length || !valid()) return cancel();
            patch({ preview: null, view:null, revise:null, begin: null });
            send(keys);
          } });
        } else if ('progress' in data) patch({ progress: data.progress });
        else if ('results' in data) resolve(data.results);
      },
    });
    if (!valid()) return;
    const { weather, ...recipe } = options;
    const { latitude, longitude, zone, east, north } = options.site;
    recipe.site = { latitude, longitude, zone, east, north };
    const spec = { width: 1.134, height: 1.722, watts: 430, count: 12, margin: .4, gap: .02 };
    const created = new Date().toISOString();
    const fingerprint = modelFingerprint(ids);
    const study: Study = {
      version: 1, context, created, name: created.slice(0,19).replace('T',' '), fingerprint, models: names, options: recipe,
      weather: weather && { station: weather.station, latitude: weather.latitude, longitude: weather.longitude,
        offset: weather.offset, distanceKm: weather.distanceKm, hash },
      faces, spec, placements: [], pinned: [], excluded: [], metric: weather ? 'total' : 'hours',
      active: faces[0].key, viewpoint: state.cameraCallbacks.getViewpoint?.() ?? null,
    };
    present(study, stamp);
    if (weather) patch({ study: { ...study, placements: optimise(faces, spec) } });
  } catch (error) {
    if (!signal.aborted) fail(error);
  } finally {
    stopModels();
    stopSite();
    stopInputs();
    if (running === controller) cancel();
  }
}
