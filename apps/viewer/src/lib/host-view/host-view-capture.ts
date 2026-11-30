/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Capture the current view in the host's saved-view shape (lazy chunk). The
 * camera and section planes come from the BCF viewpoint capture, so they are
 * in the same world frame a BCF viewpoint of this view would use; the element
 * lists name each element by its model and IFC GlobalId.
 */

import type { BCFViewpoint } from '@ifc-lite/bcf';
import { useViewerStore } from '@/store';
import { captureNativeBcfViewpoint } from '@/hooks/bcf/capture-viewpoint';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { resolveEntityRefGlobalIdFromState } from '@/store/resolveEntityRef';
import { MAX_VIEW_ELEMENTS, type HostSavedView, type HostViewCamera, type HostViewElement, type HostViewVec3 } from './host-view';

const vec = ({ x, y, z }: { x: number; y: number; z: number }): HostViewVec3 => [x, y, z];

export function cameraOf(viewpoint: BCFViewpoint): HostViewCamera {
  const ortho = viewpoint.orthogonalCamera;
  if (ortho) {
    return { projection: 'orthographic', position: vec(ortho.cameraViewPoint), direction: vec(ortho.cameraDirection), up: vec(ortho.cameraUpVector), viewToWorldScale: ortho.viewToWorldScale };
  }
  const persp = viewpoint.perspectiveCamera;
  if (!persp) throw new Error('The viewer has no camera to save');
  return { projection: 'perspective', position: vec(persp.cameraViewPoint), direction: vec(persp.cameraDirection), up: vec(persp.cameraUpVector), fieldOfView: persp.fieldOfView };
}

/**
 * Name renderer ids by model and GlobalId. The model is always written: a
 * GlobalId may repeat across models. Ids with no GlobalId (an element created
 * in this session, metadata still loading) are counted, not guessed.
 */
export function elementsOf(ids: Iterable<number>): { elements: HostViewElement[]; unnamed: number } {
  const state = useViewerStore.getState();
  const seen = new Set<string>();
  const elements: HostViewElement[] = [];
  let unnamed = 0;
  for (const id of ids) {
    const resolved = state.resolveGlobalIdFromModels(id);
    const ref = resolved ? { modelId: resolved.modelId, expressId: resolved.expressId } : { modelId: 'legacy', expressId: id };
    const globalId = resolveEntityRefGlobalIdFromState(state, ref);
    if (!globalId) { unnamed += 1; continue; }
    const model = ref.modelId !== 'legacy' ? ref.modelId : undefined;
    const key = `${model ?? ''}\u0000${globalId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    elements.push(model === undefined ? { globalId } : { model, globalId });
  }
  return { elements, unnamed };
}

/** The current view, and how many hidden or isolated elements it had to leave out. Rejects when the renderer is not mounted. */
export async function captureHostView(): Promise<{ view: HostSavedView; unnamedElements: number }> {
  const renderer = getGlobalRenderer();
  if (!renderer) throw new Error('The viewer is not ready to save a view (no renderer)');
  // Visibility is read before the camera capture can yield, so both describe one moment.
  const state = useViewerStore.getState();
  const models = [...state.models.values()];
  const hidden = elementsOf(state.hiddenEntities);
  const isolated = state.isolatedEntities ? elementsOf(state.isolatedEntities) : null;
  // A view the viewer's own parser would refuse to apply is never handed over as saved.
  for (const [what, list] of [['hidden', hidden.elements], ['isolated', isolated?.elements ?? []]] as const) {
    if (list.length > MAX_VIEW_ELEMENTS) throw new Error(`The view has ${list.length} ${what} elements; a saved view holds at most ${MAX_VIEW_ELEMENTS}`);
  }
  const viewpoint = await captureNativeBcfViewpoint(renderer, null, { includeSnapshot: false, includeSelection: false, includeHidden: false });
  if (!viewpoint) throw new Error('The viewer has no camera to save');
  const view: HostSavedView = { version: 1, camera: cameraOf(viewpoint) };
  // Both lists, of the models open now: a slot that was not loaded when the view was saved is left as it is on reopen.
  if (models.length > 0) {
    view.models = { visible: models.filter((m) => m.visible !== false).map((m) => m.id), hidden: models.filter((m) => m.visible === false).map((m) => m.id) };
  }
  if (hidden.elements.length > 0) view.hidden = hidden.elements;
  // An isolate none of whose elements can be named would reopen as an empty view: refuse it instead.
  if (isolated && isolated.elements.length === 0 && state.isolatedEntities!.size > 0) {
    throw new Error('The isolated elements have no IFC GlobalId, so the view cannot be saved');
  }
  if (isolated) view.isolated = isolated.elements;
  const planes = viewpoint.clippingPlanes ?? [];
  if (planes.length > 0) view.section = { planes: planes.map((p) => ({ location: vec(p.location), direction: vec(p.direction) })) };
  const unnamed = hidden.unnamed + (isolated?.unnamed ?? 0);
  if (unnamed > 0) console.warn(`[host view] ${unnamed} hidden or isolated elements have no IFC GlobalId and are not in the saved view`);
  return { view, unnamedElements: unnamed };
}
