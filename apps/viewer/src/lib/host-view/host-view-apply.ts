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
  /** Model ids in `models.visible` that are not loaded. */
  missingModels: string[];
  /** Elements in `hidden` or `isolated` that no loaded model has. */
  missingElements: number;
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

/** Renderer ids for the named elements, and how many no loaded model has. */
export function resolveElements(elements: readonly HostViewElement[]): { ids: number[]; missing: number } {
  const state = useViewerStore.getState();
  const ids: number[] = [];
  let missing = 0;
  for (const element of elements) {
    let id: number | null = null;
    const candidates = element.model !== undefined ? [element.model] : [...state.models.keys()];
    for (const modelId of candidates) {
      const local = state.models.get(modelId)?.ifcDataStore?.entities?.getExpressIdByGlobalId(element.globalId);
      // The same model-map offset the BCF viewpoint lookup uses (hooks/bcfIdLookup.ts).
      if (local !== undefined && local > 0) { id = toGlobalIdFromModels(state.models, modelId, local); break; }
    }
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
  if (view.models) {
    const shown = new Set(view.models.visible);
    const state = useViewerStore.getState();
    report.missingModels = view.models.visible.filter((id) => !state.models.has(id));
    // A list that names none of the loaded models (e.g. a single model reopened under a new id) is not
    // applied; an empty list is applied: every model hidden.
    if (view.models.visible.length === 0 || report.missingModels.length < view.models.visible.length) {
      for (const [id, model] of state.models) {
        if (model.visible !== shown.has(id)) state.setModelVisibility(id, shown.has(id));
      }
    }
  }

  // Camera and section; this also clears the selection and the hidden set.
  applyNativeBcfViewpoint(viewpointOf(view), renderer, false);

  const state = useViewerStore.getState();
  const hidden = resolveElements(view.hidden ?? []);
  report.missingElements += hidden.missing;
  let isolated: Set<number> | null = null;
  if (view.isolated) {
    const resolved = resolveElements(view.isolated);
    report.missingElements += resolved.missing;
    // Assemblies resolve to their parts, as every isolate does (#3338).
    isolated = new Set(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, resolved.ids));
  }
  // Both channels in one write: the single setters clear each other.
  state.restoreVisibilityState({ isolated, ghostExcept: null, hidden: new Set(hidden.ids) });
  return report;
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
