/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { objectIdentity } from '@/utils/objectIdentity';
import { getGlobalRenderer } from '../renderer-ref';
import { isGeometryHeld } from '../pick-gating';
import { isSceneSettled } from '../scene-settled';
import { viewportCaptureOptions } from '../viewport-capture';
import { readViewerCamera, type ViewerCameraSnapshot } from '../photoreal/photoreal-camera';
import { readLiveStatus } from '../photoreal/photoreal-state';
import { getPhotorealHdri, getPhotorealSettings } from '../photoreal/photoreal-settings-store';
import { photorealEditKey } from '../photoreal/photoreal-viewer-lookups';
import { photorealContentKey } from '../photoreal/photoreal-watch';
import { isVisibleInView } from './guide';

export class CaptureError extends Error {}

export interface ShotFrame {
  camera: ViewerCameraSnapshot;
  models: string[];
  revision: string;
}

export function captureBlocker(): string | null {
  const state = useViewerStore.getState();
  const renderer = getGlobalRenderer();
  if (state.cesiumEnabled) return 'Exit World before capturing a model-only view.';
  if (!renderer || !state.models.size || !Array.from(state.models.values()).some(model => model.visible)) {
    return 'Show a model in the 3D viewport first.';
  }
  const frame = viewportCaptureOptions(renderer);
  if (!frame || isGeometryHeld(state) || !isSceneSettled(state) || state.cameraCallbacks.isCameraTweening?.()) {
    return 'Wait for the 3D view to finish loading and moving.';
  }
  if (frame.terrainClipY != null || renderer.getExternalTileLayer() || state.siteContextModels.size || state.siteContextAbort
    || Array.from(state.models.values()).some(model => model.terrainImagery)) {
    return 'Remove site context, terrain imagery and external tiles before capturing.';
  }
  if (state.appearanceReferences.size || state.appearanceReferenceEntry || state.dxfUnderlays.some(layer => layer.visible3D)
    || renderer.getPointCloudAssetCount() || renderer.gaussianSplats.getBounds()) {
    return 'Remove reference images, visible DXF layers, point clouds and splats before capturing.';
  }
  return null;
}

// Saved shots outlive the page, but objectIdentity numbers restart on reload.
const session = crypto.getRandomValues(new Uint32Array(4)).join('-');

/** A reload can preserve the model ID and loadedAt. Track the loaded data,
 * not the wrapper that also changes on rename, collapse or visibility edits. */
export function modelSessionKeys(models: ReadonlyMap<string, FederatedModel>): string[] {
  return Array.from(models, ([id, model]) => JSON.stringify([
    session, id, model.loadedAt, objectIdentity(model.sourceFile),
    objectIdentity(model.ifcDataStore), objectIdentity(model.geometryResult),
  ]));
}

export function sameModels(models: readonly string[]): boolean {
  const current = new Set(modelSessionKeys(useViewerStore.getState().models));
  return models.length > 0 && current.size === models.length && models.every(key => current.has(key));
}

/** Scalar lighting is compared by value. Immutable probe and grid data can
 * be megabytes, so compare by replacement without walking their pixels. */
export function environmentRevision(environment: RenderOptions['environment']) {
  if (!environment) return null;
  const { daylightVolume, specularMipmaps, diffuseIrradiance, ...lighting } = environment;
  return [lighting, objectIdentity(daylightVolume), objectIdentity(specularMipmaps), objectIdentity(diffuseIrradiance)];
}

/** All metadata stays local. Capture checks never walk mesh arrays. */
export function readFrame(renderer: Renderer, trace: boolean, selection: boolean): ShotFrame {
  const blocked = captureBlocker();
  if (blocked) throw new CaptureError(blocked);
  const options = viewportCaptureOptions(renderer);
  if (!options || renderer !== getGlobalRenderer()) throw new CaptureError('The viewport changed. Retake this shot.');
  const state = useViewerStore.getState();
  const scene = renderer.getScene();
  const canvas = renderer.getCanvas();
  const revision = JSON.stringify([
    objectIdentity(renderer), canvas.clientWidth, canvas.clientHeight,
    photorealContentKey(options, renderer.getPickGeometryRevision(), scene.getColorOverrides()), photorealEditKey(),
    scene.getInstancedEntityRevision?.(), objectIdentity(options.ghostExceptIds), objectIdentity(state.elementOpacity),
    objectIdentity(state.appearanceAssignments), objectIdentity(state.appearanceDraft), state.typeVisibility,
    options.clearColor, options.visualEnhancement, environmentRevision(options.environment), options.sunShadows, options.buildingRotation,
    Array.from(state.models, ([id, model]) => [id, model.visible]),
    // Guide pixels depend on membership, independent of Set identity or insertion order.
    selection && [options.selectedId, [...(options.selectedIds ?? [])].sort((a, b) => a - b), options.selectedModelIndex],
    (trace || readLiveStatus() === 'ready') && [getPhotorealSettings(), objectIdentity(getPhotorealHdri())],
  ]);
  return { camera: readViewerCamera(renderer), models: modelSessionKeys(state.models), revision };
}

export function selectedIds(options: RenderOptions): number[] {
  const ids = options.selectedIds?.size ? [...options.selectedIds] : options.selectedId == null ? [] : [options.selectedId];
  return ids.filter(id => isVisibleInView(id, options));
}

/** Rendering can resize the drawing buffer and update the aspect. The pose and
 * lens still belong to the user, so restoration must check those independently. */
export function samePose(a: ViewerCameraSnapshot, b: ViewerCameraSnapshot): boolean {
  const values = (c: ViewerCameraSnapshot) => [c.p, c.t, c.u, c.orthographic, c.orthoSize, c.fovDeg, c.shiftX, c.shiftY];
  return JSON.stringify(values(a)) === JSON.stringify(values(b));
}

/** Runs synchronously inside the viewport lease. A later user action wins over restoration. */
export function compose(framing: 'current' | 'subject' | 'context', renderer: Renderer): void | (() => void) {
  if (framing === 'current') return;
  const camera = renderer.getCamera();
  const before = readViewerCamera(renderer);
  if (framing === 'subject') {
    const options = viewportCaptureOptions(renderer);
    const ids = options && selectedIds(options);
    const bounds = ids?.length && ids.length === (options?.selectedIds?.size || 1)
      ? useViewerStore.getState().cameraCallbacks.selectionBounds?.() : null;
    if (!bounds) throw new CaptureError('Select visible objects to frame the subject.');
    void camera.frameBounds(bounds.min, bounds.max, 0, 1 / 0.7);
  } else if (before.orthographic) {
    camera.setOrthoSize(before.orthoSize * 1.3);
  } else {
    const { p, t } = before;
    camera.setPosition(p.x + 0.3 * (p.x - t.x), p.y + 0.3 * (p.y - t.y), p.z + 0.3 * (p.z - t.z));
  }
  const framed = readViewerCamera(renderer);
  return () => {
    if (!samePose(readViewerCamera(renderer), framed)) return;
    void camera.animateToWithUp(before.p, before.t, before.u, 0);
    camera.setOrthoSize(before.orthoSize);
  };
}
