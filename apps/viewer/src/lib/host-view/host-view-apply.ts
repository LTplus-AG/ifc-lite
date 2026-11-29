/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Apply a host's saved view (lazy chunk). The camera and section go through
 * the BCF viewpoint path every viewpoint uses (world frame to render frame,
 * the shared section channel); model visibility, hidden and isolated elements
 * are then written through the store's own channels, resolved per model so a
 * GlobalId two discipline models share lands on the model the view named.
 */

import type { BCFViewpoint } from '@ifc-lite/bcf';
import { useViewerStore } from '@/store';
import { applyNativeBcfViewpoint } from '@/hooks/bcf/apply-viewpoint';
import { getGlobalRenderer, subscribeGlobalRenderer } from '@/lib/renderer-ref';
import { resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { HostSavedView, HostViewElement, HostViewVec3 } from './host-view';

export interface HostViewApplyReport {
  /** Model ids in `models` that are not loaded. */
  missingModels: string[];
  /** Elements in `hidden` or `isolated` that no loaded model has, or that name no model and are in several. */
  missingElements: number;
  /** The view isolates elements but none of them is loaded, so isolation was not applied (it would hide everything). */
  isolationSkipped?: true;
}

const point = ([x, y, z]: HostViewVec3) => ({ x, y, z });
/** BCF's default when a perspective view does not say. */
const DEFAULT_FIELD_OF_VIEW = 60;

/** The camera and section as a world-frame BCF viewpoint without components. */
export function viewpointOf(view: HostSavedView): BCFViewpoint {
  const { camera } = view;
  const pose = { cameraViewPoint: point(camera.position), cameraDirection: point(camera.direction), cameraUpVector: point(camera.up) };
  const viewpoint: BCFViewpoint = { guid: 'host-view' };
  if (camera.projection === 'orthographic') {
    viewpoint.orthogonalCamera = { ...pose, viewToWorldScale: camera.viewToWorldScale! }; // required by the shape check
  } else {
    viewpoint.perspectiveCamera = { ...pose, fieldOfView: camera.fieldOfView ?? DEFAULT_FIELD_OF_VIEW };
  }
  viewpoint.clippingPlanes = (view.section?.planes ?? []).map((plane) => ({ location: point(plane.location), direction: point(plane.direction) }));
  return viewpoint;
}

/**
 * The models an element may be in: the model it names; when that model is
 * not loaded and exactly one model is (a single model reopens under a new
 * id), that one. An element of an older view that names no model may be in
 * any; it resolves only when exactly one model has its GlobalId.
 */
function candidatesFor(element: HostViewElement, loaded: string[]): string[] {
  if (element.model === undefined) return loaded;
  if (loaded.includes(element.model)) return [element.model];
  return loaded.length === 1 ? loaded : [];
}

/** Renderer ids for the named elements, and how many could not be resolved (not loaded, or ambiguous). */
export function resolveElements(elements: readonly HostViewElement[]): { ids: number[]; missing: number } {
  const state = useViewerStore.getState();
  const loaded = [...state.models.keys()];
  const ids: number[] = [];
  let missing = 0;
  for (const element of elements) {
    let id: number | null = null;
    let matches = 0;
    for (const modelId of candidatesFor(element, loaded)) {
      const local = state.models.get(modelId)?.ifcDataStore?.entities?.getExpressIdByGlobalId(element.globalId);
      // The same model-map offset the BCF viewpoint lookup uses (hooks/bcfIdLookup.ts).
      if (local !== undefined && local > 0) { matches += 1; id = toGlobalIdFromModels(state.models, modelId, local); }
    }
    // Two models hold an unqualified GlobalId: which one the view meant is unknown, so neither is guessed.
    if (matches > 1) id = null;
    // A single model opened without federation keeps its data in the legacy store.
    if (id === null && state.models.size === 0 && element.model === undefined) {
      const local = state.ifcDataStore?.entities?.getExpressIdByGlobalId(element.globalId);
      if (local !== undefined && local > 0) id = local;
    }
    if (id === null) missing += 1;
    else ids.push(id);
  }
  return { ids, missing };
}

/** Apply now. Throws when the renderer is not mounted. */
export function applyHostView(view: HostSavedView): HostViewApplyReport {
  const renderer = getGlobalRenderer();
  if (!renderer) throw new Error('The viewer is not ready to show a view (no renderer)');
  const report: HostViewApplyReport = { missingModels: [], missingElements: 0 };

  // Models first: hidden models leave the framing and the section range.
  if (view.models) applyModelVisibility(view.models, report);

  // Camera and section; this also clears the selection and the hidden set.
  applyNativeBcfViewpoint(viewpointOf(view), renderer, false);

  const state = useViewerStore.getState();
  const hidden = resolveElements(view.hidden ?? []);
  report.missingElements += hidden.missing;
  let isolated: Set<number> | null = null;
  if (view.isolated) {
    const resolved = resolveElements(view.isolated);
    report.missingElements += resolved.missing;
    // None of the isolated elements is loaded (its slot failed, say): an empty isolate would hide
    // everything, so isolation is skipped and reported. An isolate saved empty stays empty.
    if (view.isolated.length > 0 && resolved.ids.length === 0) report.isolationSkipped = true;
    // Assemblies resolve to their parts, as every isolate does (#3338).
    else isolated = new Set(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, resolved.ids));
  }
  // Both channels in one write: the single setters clear each other.
  state.restoreVisibilityState({ isolated, ghostExcept: null, hidden: new Set(hidden.ids) });
  return report;
}

/**
 * Show `visible`, hide `hidden`; leave a loaded model in neither as it is.
 * Without `hidden` (older views) every loaded model not in `visible` is
 * hidden. A single model under an id the view does not know (reopened) takes
 * the view's only entry, if it has exactly one.
 */
function applyModelVisibility(models: NonNullable<HostSavedView['models']>, report: HostViewApplyReport): void {
  const state = useViewerStore.getState();
  const loaded = [...state.models.keys()];
  const named = [...models.visible, ...(models.hidden ?? [])];
  report.missingModels = named.filter((id) => !state.models.has(id));
  const target = new Map<string, boolean>();
  if (loaded.length === 1 && !named.some((id) => state.models.has(id))) {
    if (named.length === 1) target.set(loaded[0], models.visible.length === 1);
    else if (named.length === 0 && models.hidden === undefined) target.set(loaded[0], false); // an older view: nothing shown
  } else {
    const shown = new Set(models.visible);
    const hidden = models.hidden ? new Set(models.hidden) : null;
    for (const id of loaded) {
      if (shown.has(id)) target.set(id, true);
      else if (!hidden || hidden.has(id)) target.set(id, false);
    }
  }
  for (const [id, visible] of target) if (state.models.get(id)?.visible !== visible) state.setModelVisibility(id, visible);
}

const loadsSettled = (): boolean => {
  const state = useViewerStore.getState();
  if (state.loading || state.geometryStreamingActive) return false;
  for (const model of state.models.values()) {
    if (model.loadState !== undefined && model.loadState !== 'complete' && model.loadState !== 'error') return false;
  }
  return getGlobalRenderer() !== null;
};

const nextFrame = () => new Promise<void>((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
  else setTimeout(resolve, 16);
});

/**
 * Apply once every model has loaded and the renderer is mounted, after the
 * frame in which the load's own camera fit runs, so that fit cannot replace
 * the view's camera.
 */
export async function applyHostViewAfterLoad(view: HostSavedView, isCurrent: () => boolean = () => true, timeoutMs = 120_000): Promise<HostViewApplyReport | null> {
  if (!loadsSettled()) {
    await new Promise<void>((resolve, reject) => {
      let unsubscribeStore = () => {};
      let unsubscribeRenderer = () => {};
      const done = (error?: Error) => {
        clearTimeout(timer);
        unsubscribeStore();
        unsubscribeRenderer();
        if (error) reject(error); else resolve();
      };
      const check = () => { if (loadsSettled()) done(); };
      const timer = setTimeout(() => done(new Error('The models did not finish loading in time')), timeoutMs);
      unsubscribeStore = useViewerStore.subscribe(check);
      unsubscribeRenderer = subscribeGlobalRenderer(check);
      check();
    });
  }
  await nextFrame();
  await nextFrame();
  // Checked again after the wait: a model opened meanwhile must not get this view.
  return isCurrent() ? applyHostView(view) : null;
}
