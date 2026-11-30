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
import type { HostSavedView, HostViewVec3 } from './host-view';
import { resolveElements, resolveModelVisibility, type SkippedElement } from './host-view-resolve';

/** The most skipped elements a report lists one by one; `missingElements` counts them all. */
const MAX_REPORTED_SKIPS = 100;

/** What a view did: what it applied, and what it skipped and why. */
export interface HostViewApplyReport {
  applied: {
    /** Open models whose visibility the view set. */
    models: string[];
    /** Elements hidden. */
    hidden: number;
    /** Elements isolated; null when the view isolates nothing or isolation was skipped. */
    isolated: number | null;
  };
  /** Model ids the view names that are not open. */
  missingModels: string[];
  /** How many hidden or isolated elements resolved to nothing. */
  missingElements: number;
  /** The first of them, each with its list and reason (`model-not-loaded`, `not-in-model`, `ambiguous`). */
  skippedElements: Array<SkippedElement & { list: 'hidden' | 'isolated' }>;
  /** The view isolates elements but none resolved: isolating nothing would hide everything, so isolation was not applied. */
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

/** Apply now. Throws when the renderer is not mounted. */
export function applyHostView(view: HostSavedView): HostViewApplyReport {
  const renderer = getGlobalRenderer();
  if (!renderer) throw new Error('The viewer is not ready to show a view (no renderer)');
  const report: HostViewApplyReport = { applied: { models: [], hidden: 0, isolated: null }, missingModels: [], missingElements: 0, skippedElements: [] };
  const noteSkipped = (list: 'hidden' | 'isolated', skipped: SkippedElement[]) => {
    report.missingElements += skipped.length;
    for (const element of skipped) if (report.skippedElements.length < MAX_REPORTED_SKIPS) report.skippedElements.push({ ...element, list });
  };

  // Models first: hidden models leave the framing and the section range.
  if (view.models) {
    const { target, notLoaded } = resolveModelVisibility(view.models);
    report.missingModels = notLoaded;
    const state = useViewerStore.getState();
    for (const [id, visible] of target) if (state.models.get(id)?.visible !== visible) state.setModelVisibility(id, visible);
    report.applied.models = [...target.keys()];
  }

  // Camera and section; this also clears the selection and the hidden set.
  applyNativeBcfViewpoint(viewpointOf(view), renderer, false);

  const state = useViewerStore.getState();
  const hidden = resolveElements(view.hidden ?? []);
  noteSkipped('hidden', hidden.skipped);
  // After de-duplication: the count is what is hidden, not how many references named it.
  const hiddenIds = new Set(hidden.ids);
  report.applied.hidden = hiddenIds.size;
  let isolated: Set<number> | null = null;
  if (view.isolated) {
    const resolved = resolveElements(view.isolated);
    noteSkipped('isolated', resolved.skipped);
    // Nothing resolved (the slot failed, say): an empty isolate would hide everything, so it is skipped
    // and reported. An isolate saved empty stays empty.
    if (view.isolated.length > 0 && resolved.ids.length === 0) report.isolationSkipped = true;
    else {
      // Assemblies resolve to their parts, as every isolate does (#3338).
      isolated = new Set(resolvePresentationIds(state.cameraCallbacks.resolveHighlightIds, resolved.ids));
      report.applied.isolated = isolated.size;
    }
  }
  // Both channels in one write: the single setters clear each other.
  state.restoreVisibilityState({ isolated, ghostExcept: null, hidden: hiddenIds });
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

/** Resolve once loads have settled; reject when they have not by `deadline`. */
function settled(deadline: number): Promise<void> {
  if (loadsSettled()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let unsubscribeStore = () => {};
    let unsubscribeRenderer = () => {};
    const done = (error?: Error) => {
      clearTimeout(timer);
      unsubscribeStore();
      unsubscribeRenderer();
      if (error) reject(error); else resolve();
    };
    const check = () => { if (loadsSettled()) done(); };
    const timer = setTimeout(() => done(new Error('The models did not finish loading in time')), Math.max(0, deadline - Date.now()));
    unsubscribeStore = useViewerStore.subscribe(check);
    unsubscribeRenderer = subscribeGlobalRenderer(check);
    check();
  });
}

/**
 * Apply once every model has loaded and the renderer is mounted, after the
 * frame in which the load's own camera fit runs, so that fit cannot replace
 * the view's camera. A load that starts during those frames is waited for
 * too, within the same time limit.
 */
export async function applyHostViewAfterLoad(view: HostSavedView, isCurrent: () => boolean = () => true, timeoutMs = 120_000): Promise<HostViewApplyReport | null> {
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      if (Date.now() >= deadline) throw new Error('The models did not finish loading in time');
      await settled(deadline);
    } catch (err) {
      // A model opened meanwhile that is still loading: the view is no longer this one's to apply (dropped, not failed).
      if (!isCurrent()) return null;
      throw err;
    }
    await nextFrame();
    await nextFrame();
  } while (!loadsSettled());
  // Checked again after the wait: a model opened meanwhile must not get this view.
  return isCurrent() ? applyHostView(view) : null;
}
