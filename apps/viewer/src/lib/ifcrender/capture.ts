/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { isFeatureEnabled } from '../features';
import { getGlobalRenderer } from '../renderer-ref';
import { captureViewportFrame, viewportCaptureOptions } from '../viewport-capture';
import { readViewerCamera } from '../photoreal/photoreal-camera';
import { photorealActive } from '../photoreal/photoreal-state';
import { getPhotorealSettings } from '../photoreal/photoreal-settings-store';
import { captureBlocker, CaptureError, compose, readFrame, sameModels, samePose, selectedIds, type ShotFrame } from './frame';
import { describeLight, materialSuggestions, visibleOwners } from './guide';

export { captureBlocker };

export interface Shot extends ShotFrame {
  id: string;
  image: Blob;
  width: number;
  height: number;
  materials: string[];
  materialPickFailed?: boolean;
  light: string;
  guide?: Blob;
  trace: boolean;
  originalCameraKey?: string;
}

interface CaptureOptions {
  trace: boolean;
  selection: boolean;
  framing: 'current' | 'subject' | 'context';
}

function changed(renderer: Renderer, frame: ShotFrame & { originalCameraKey?: string }, trace: boolean, selection: boolean): boolean {
  if (!sameModels(frame.models) || (trace && !isFeatureEnabled('view.render'))) return true;
  const current = readFrame(renderer, trace, selection);
  return current.revision !== frame.revision || (current.camera.key !== frame.camera.key && current.camera.key !== frame.originalCameraKey);
}

// Only a change to an otherwise permitted view can be acknowledged. A different
// model, a blocked layer, or an out-of-date selection guide requires a retake.
export function shotStatus(shot: Shot): 'ready' | 'changed' | 'blocked' {
  const renderer = getGlobalRenderer();
  try {
    if (!renderer || !sameModels(shot.models) || (shot.trace && !isFeatureEnabled('view.render'))) return 'blocked';
    if (!changed(renderer, shot, shot.trace, !!shot.guide)) return 'ready';
    return shot.guide ? 'blocked' : 'changed';
  } catch {
    // A lost viewport, loading scene or newly forbidden layer invalidates a reviewed view.
    return 'blocked';
  }
}

export function restoreShotCamera(shot: Shot): boolean {
  const renderer = getGlobalRenderer();
  const apply = useViewerStore.getState().cameraCallbacks.applyViewpoint;
  if (!renderer || !apply || !sameModels(shot.models) || captureBlocker()) return false;
  const { p, t, u, fovDeg, orthographic, orthoSize, shiftX, shiftY } = shot.camera;
  if (!orthographic) renderer.getCamera().setLensShift(shiftX, shiftY);
  apply({ position: p, target: t, up: u, fov: fovDeg * Math.PI / 180,
    projectionMode: orthographic ? 'orthographic' : 'perspective', orthoSize }, false);
  return true;
}

async function raster(
  renderer: Renderer, guide: boolean, signal: AbortSignal, verify: (camera?: ShotFrame['camera']) => void, framing: CaptureOptions['framing'],
) {
  let pose: ReturnType<typeof readViewerCamera> | undefined;
  let failure: unknown;
  const copy = await captureViewportFrame(renderer, {
    signal,
    options: {
      hoverOutline: null, capHighlight: null, selectedItemId: undefined,
      ...(!guide && { selectedId: null, selectedIds: new Set<number>(), selectedModelIndex: undefined }),
    },
    prepare() {
      try {
        verify();
        const restore = compose(framing, renderer);
        pose = readViewerCamera(renderer);
        return restore;
      } catch (error) {
        failure = error;
        throw error;
      }
    },
    afterRender() {
      if (!pose || !samePose(readViewerCamera(renderer), pose)) throw new CaptureError('Camera moved during capture.');
    },
    read(canvas) {
      // The drawing buffer expires on presentation. Own the pixels before yielding.
      const target = new OffscreenCanvas(canvas.width, canvas.height);
      const ctx = target.getContext('2d', { alpha: false });
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(canvas, 0, 0);
      const camera = readViewerCamera(renderer);
      const view = viewportCaptureOptions(renderer)!;
      // Start the pick against this exact projection and clip state, before the
      // lease restores a temporary composition. A stale pick yields no cues.
      const owners = guide ? null : visibleOwners(renderer, view);
      return { target, camera, owners };
    },
  });
  verify(copy?.camera);
  if (failure) throw failure;
  if (!copy) throw new CaptureError('Could not capture the viewport. Wait for the model to finish drawing and try again.');
  const { target, camera, owners } = copy;
  return { image: await target.convertToBlob({ type: 'image/png' }), width: target.width, height: target.height, camera, owners };
}

async function capture(signal: AbortSignal, options: CaptureOptions): Promise<Shot> {
  signal.throwIfAborted();
  const renderer = getGlobalRenderer();
  const blocker = captureBlocker();
  if (!renderer || blocker) throw new CaptureError(blocker ?? 'Open the 3D viewport first.');
  const { trace, selection, framing } = options;
  if (trace && (!isFeatureEnabled('view.render') || !photorealActive())) throw new CaptureError('Start Render before capturing a traced still.');
  if (selection && trace) throw new CaptureError('Use a viewport capture for a selection guide.');
  if (trace && framing !== 'current') throw new CaptureError('Compose the current view before capturing a traced still.');
  const frame = readFrame(renderer, trace, selection);
  const verify = (rendered?: ShotFrame['camera']) => {
    signal.throwIfAborted();
    if (rendered && rendered.aspect !== frame.camera.aspect) {
      // The first full-resolution frame can establish a new buffer aspect.
      // Accept only the aspect presented by that submission after restoration.
      const restored = readViewerCamera(renderer);
      if (restored.aspect === rendered.aspect && samePose(restored, frame.camera)) frame.camera = restored;
    }
    if (changed(renderer, frame, trace, selection) || (trace && !photorealActive())) {
      throw new CaptureError('The view changed during capture. Retake the shot.');
    }
  };
  verify();
  const view = viewportCaptureOptions(renderer)!;
  const selected = selection ? selectedIds(view) : [];
  if (selection && !selected.length) throw new CaptureError('Select visible objects for the finish guide.');
  let source;
  if (trace) {
    const { exportPhotorealStill, photorealViewportSize } = await import('../photoreal/photoreal-host');
    verify();
    const size = photorealViewportSize();
    if (!size) throw new CaptureError('The Render viewport is unavailable.');
    const image = await exportPhotorealStill(size, false, undefined, signal);
    verify();
    source = { ...size, image, camera: frame.camera, owners: visibleOwners(renderer, view) };
  } else {
    source = await raster(renderer, false, signal, verify, framing);
  }
  verify();
  const owners = await source.owners;
  verify();
  if (selection) {
    if (!owners) throw new CaptureError('Could not check visibility for the selection guide. Retake the shot or disable the guide.');
    if (!selected.some(id => owners.has(id))) throw new CaptureError('Bring the selection into view for the finish guide.');
  }
  const guide = selection ? await raster(renderer, true, signal, verify, framing) : undefined;
  verify();
  if (guide && (guide.width !== source.width || guide.height !== source.height || guide.camera.key !== source.camera.key)) {
    throw new CaptureError('The viewport resized during capture. Retake the shot.');
  }
  const { camera, image, width, height } = source;
  const light = describeLight(camera, view, trace ? getPhotorealSettings() : undefined);
  // Last, because it may read a stored copy: a view that changes meanwhile shows in shotStatus and costs no retake.
  const cues = owners && await materialSuggestions(renderer, owners, view, signal);
  signal.throwIfAborted();
  return { id: crypto.randomUUID(), ...frame, camera, originalCameraKey: frame.camera.key,
    image, width, height, trace, light, materials: cues?.materials ?? [], materialPickFailed: !cues || cues.incomplete, guide: guide?.image };
}

export async function captureShot(signal: AbortSignal, options: CaptureOptions): Promise<Shot> {
  try {
    return await capture(signal, options);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CaptureError) throw error;
    throw new CaptureError(options.trace
      ? 'The traced still failed. Check Render settings and try again.'
      : 'Could not capture the model. Check that the 3D view is ready and try again.');
  }
}
