/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Engine, RenderLoop, type Render, type RenderLoopStatus } from '@meimu/mutracer';
import { applyViewerCamera } from './photoreal-camera.js';
import { PhotorealMeshes } from './photoreal-meshes.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { PhotorealCamera } from './photoreal-projection.js';
import { PhotorealEnvironment } from './photoreal-environment.js';
import { renderPhotorealStill } from './photoreal-export-job.js';
import { renderPhotorealVideo } from './photoreal-video-job.js';
import { photorealDeviceExportLimits } from './photoreal-export-size.js';
import { photorealDisplaySettings, photorealRenderSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import { photorealLoopSettingsKey, photorealRunOutcome } from './photoreal-run-outcome.js';
import {
  queueBehindStill,
  type PhotorealExportRequest, type PhotorealWorkerCommand, type PhotorealWorkerEvent, type PhotorealWorkerView,
} from './photoreal-worker-protocol.js';
import { PHOTOREAL_LOOP_OPTIONS, PHOTOREAL_PREVIEW_SCALE, photorealCameraOnlyChange } from './photoreal-loop.js';
import { PhotorealPreviewScale } from './photoreal-preview-scale.js';
import { PhotorealNavigationSync } from './photoreal-navigation.js';

const post = (message: PhotorealWorkerEvent) => self.postMessage(message);

let engine: Engine | null = null;
let loop: RenderLoop | null = null;
let navigation: PhotorealNavigationSync | null = null;
const previewScale = new PhotorealPreviewScale(PHOTOREAL_PREVIEW_SCALE);
let scene: Pick<PhotorealSceneData, 'anchor' | 'bounds'> | null = null;
let revision = 0;
let finishedRevision = 0;
let lastView: PhotorealWorkerView | null = null;
let settingsKey = '';
let failed = false;
const meshes = new PhotorealMeshes();
/** The session paused the viewer's trace; a still must not restart it. */
let paused = false;
let hdri: PhotorealHdri | null = null;
/** The running still export; other commands wait for it in `queued`. */
let exporting: { id: number; abort: AbortController } | null = null;
const queued: PhotorealWorkerCommand[] = [];
const camera = new PhotorealCamera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
const environment = new PhotorealEnvironment();

function fail(error: unknown): void {
  if (failed) return;
  failed = true;
  loop?.stop();
  post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
}

/** Whether the canvas holds an image of the current scene at the current size. */
let imageReady = false;
/** The last Render instance successfully presented to the canvas, as fallback for PNG readback. */
let lastPresented: Render | null = null;
/** The worker's WebGPU OffscreenCanvas, used to snapshot each presented frame. */
let renderCanvas: OffscreenCanvas | null = null;
/** Independent 2D snapshot of the last presented frame so capture never reads a mutating target. */
let snapshotCanvas: OffscreenCanvas | null = null;
let snapshotReady = false;
/** A new scene arrived since the last full setup committed it. */
let sceneReplaced = false;

function capturePresentedSnapshot(): void {
  if (!renderCanvas || renderCanvas.width <= 0 || renderCanvas.height <= 0 || typeof OffscreenCanvas === 'undefined') {
    snapshotReady = false;
    return;
  }
  try {
    if (!snapshotCanvas || snapshotCanvas.width !== renderCanvas.width || snapshotCanvas.height !== renderCanvas.height) {
      snapshotCanvas = new OffscreenCanvas(renderCanvas.width, renderCanvas.height);
    }
    const ctx = snapshotCanvas.getContext('2d');
    if (!ctx) { snapshotReady = false; return; }
    ctx.clearRect(0, 0, snapshotCanvas.width, snapshotCanvas.height);
    ctx.drawImage(renderCanvas, 0, 0);
    snapshotReady = true;
  } catch {
    // swallow-ok: headless/mock OffscreenCanvas environments may not support 2D drawImage; fallback to Display.toBlob
    snapshotReady = false;
  }
}

/** Statuses that tell the viewer to show the canvas. */
const SHOWS_IMAGE = new Set<RenderLoopStatus>(['previewing', 'converging', 'denoising', 'finished']);

/** Hold back statuses that would reveal the canvas before its first image. */
function postStatus(status: RenderLoopStatus): void {
  if (SHOWS_IMAGE.has(status) && !imageReady) return;
  post({ type: 'status', revision, status });
}

self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  fail(event.reason);
});

async function initialize(canvas: OffscreenCanvas): Promise<void> {
  renderCanvas = canvas;
  const next = new Engine({ canvas, backend: 'webgpu' });
  try {
    await next.init();
  } catch (error) {
    next.dispose();
    throw error;
  }
  engine = next;
  engine.bvhBuilder = 'tinybvh';
  engine.camera = camera;
  loop = new RenderLoop(engine, PHOTOREAL_LOOP_OPTIONS);
  navigation = new PhotorealNavigationSync(engine);
  loop.addSync(navigation);
  // MuTracer reports 'previewing' while it still holds back the first preview
  // frame, so the status alone does not say the canvas holds this scene's
  // image. Only a successful presentation does.
  const display = engine.display;
  const present = display.present.bind(display);
  display.present = (render) => {
    const shown = present(render);
    if (shown) {
      lastPresented = shown;
      capturePresentedSnapshot();
      if (!imageReady) {
        imageReady = true;
        if (loop) postStatus(loop.status);
      }
    }
    if (shown && loop && render === loop.preview && navigation?.active) {
      const scale = previewScale.presented(performance.now());
      if (scale !== undefined) loop.preview.resolutionScale = scale;
    } else if (render !== loop?.preview || !navigation?.active) {
      previewScale.pause();
    }
    return shown;
  };
  loop.on('status', ({ status }) => {
    if (status === 'error') {
      fail(loop?.lastError ?? engine?.lastError ?? new Error('Render mode stopped: tracing failed'));
    } else {
      // A finished loop idles without GPU work and picks up the next camera
      // edit on its own; stopping it here could strand an uncommitted edit.
      if (status === 'finished') finishedRevision = revision;
      postStatus(status);
    }
  });
  loop.on('sample', ({ samples }) => post({ type: 'sample', revision, samples }));
  next.on('devicelost', ({ reason }) => fail(new Error(`Render worker lost its WebGPU device: ${reason}`)));
  const limits = next.device?.limits;
  if (!limits) throw new Error('Render mode requires WebGPU.');
  post({ type: 'ready', limits: photorealDeviceExportLimits(limits) });
}

function run(view: PhotorealWorkerView): void {
  if (!engine || !loop || !scene || !engine.scene) return;
  paused = false;
  previewScale.setFramePeriod(view.framePeriodMs);
  if (view.revision === revision) {
    if (finishedRevision === revision) {
      // A pause can finish its last in-flight work without emitting a fresh
      // status transition when the viewer comes back to the identical view.
      post({ type: 'status', revision, status: 'finished' });
      return;
    }
  } else if (revision >= 0 && lastView && photorealCameraOnlyChange(lastView, view)) {
    // Navigation: keep the loop running. MuTracer sees consecutive camera
    // edits, traces its low-resolution denoised preview while they continue
    // and refines the final image as soon as they stop.
    // The loop commits the edit on its next tick. Committing here would
    // cancel the preview's in-flight denoise on every frame of a drag, and
    // no preview would ever reach the canvas.
    applyViewerCamera(view.camera, scene.anchor, scene.bounds, camera, view.settings);
    navigation?.moved(PHOTOREAL_LOOP_OPTIONS.idleMs);
    revision = view.revision;
    lastView = view;
    // The canvas still holds this scene's last image, so the overlay stays
    // up through the motion. A loop that just finished has not traced this
    // camera yet: report the motion as previewing, not as a finished view.
    // Its own 'finished' for this revision follows once the image exists.
    postStatus(loop.status === 'finished' ? 'previewing' : loop.status);
  } else {
    loop.stop();
    // A new scene, trace settings or size change what a preview costs: a
    // scale that was too slow before may keep up now.
    previewScale.reset();
    const resized = view.width !== lastView?.width || view.height !== lastView?.height;
    if (resized) {
      engine.display.setSize(view.width, view.height);
      imageReady = false;
      lastPresented = null;
      snapshotReady = false;
    }
    const environmentChanged = applyLighting(view);
    applyViewerCamera(view.camera, scene.anchor, scene.bounds, camera, view.settings);
    const nextSettingsKey = photorealLoopSettingsKey(view.settings);
    const sameLoopSettings = nextSettingsKey === settingsKey;
    settingsKey = nextSettingsKey;
    Object.assign(loop.final, photorealRenderSettings(view.settings));
    // Commit before tagging events with the new revision. MuTracer invalidates
    // old samples and pending denoise work on commit.
    const outcome = photorealRunOutcome({
      committed: engine.update(), environmentChanged, resized, sameLoopSettings, finished: finishedRevision === revision,
    });
    if (outcome === 'restart') loop.final.restart();
    // A paused loop can still present late work of the old scene after the
    // 'scene' message. The commit above drops pending work, so only an image
    // presented from here on shows the new scene.
    if (sceneReplaced) {
      imageReady = false;
      lastPresented = null;
      snapshotReady = false;
      sceneReplaced = false;
    }
    revision = view.revision;
    lastView = view;
    post({ type: 'environment', revision, ...environment.state });
    if (outcome === 'keep') {
      // Nothing MuTracer traces changed, so no new 'finished' would come:
      // the completed image is this revision's image. Present it again so
      // grading from this revision applies.
      engine.display.present(loop.final);
      finishedRevision = revision;
      post({ type: 'sample', revision, samples: loop.samples });
      post({ type: 'status', revision, status: 'finished' });
      return;
    }
  }
  loop.start();
}

/** Apply lighting and grading, for the viewer's view and a still; true when the lighting changed what is traced. */
function applyLighting(view: Pick<PhotorealWorkerView, 'settings' | 'sun'>): boolean {
  if (!engine?.scene) return false;
  Object.assign(engine.display, photorealDisplaySettings(view.settings));
  return environment.apply(engine.scene, view.settings, view.sun, hdri);
}

async function exportStill(request: PhotorealExportRequest): Promise<void> {
  const { id } = request;
  if (!engine || !scene || !engine.scene) {
    post({ type: 'export-error', id, message: 'Render mode has no scene to export yet.', aborted: false });
    return;
  }
  const abort = new AbortController();
  // Until update() says otherwise, assume the still changed the engine: a
  // throw after applyLighting must still re-apply the viewer's view.
  let committed = true;
  try {
    exporting = { id, abort };
    loop?.stop();
    applyLighting(request.view);
    committed = engine.update();
    const render = request.animation ? renderPhotorealVideo : renderPhotorealStill;
    const blob = await render(engine, scene, request, abort.signal, (progress) => post({ type: 'export-progress', id, progress }));
    post({ type: 'export-done', id, blob });
  } catch (error) {
    post({ type: 'export-error', id, message: error instanceof Error ? error.message : String(error), aborted: abort.signal.aborted });
  } finally {
    exporting = null;
    if (!failed) resumeViewer(committed); // after a failure the engine is gone
    while (queued.length > 0 && !exporting) void handle(queued.shift()!);
  }
}

/** Back to the viewer's own trace after a still, unless it is paused or a queued command takes over. */
function resumeViewer(committed: boolean): void {
  if (!lastView) return;
  if (committed) {
    // The still committed lighting the viewer's image does not have. Revision
    // -1 marks the view for re-applying, by this resume or a later one.
    revision = -1;
    finishedRevision = -1;
    // The commit may have invalidated the viewer's samples: the replay must
    // restart rather than keep or continue that image.
    settingsKey = '';
  }
  if (paused || queued.some((command) => command.type === 'pause' || command.type === 'run' || command.type === 'export')) return;
  if (revision === -1) run(lastView);
  else if (finishedRevision !== revision) loop?.start(); // the still interrupted the viewer's trace
}

self.onmessage = ({ data }: MessageEvent<PhotorealWorkerCommand>) => {
  if (data.type === 'export-cancel') {
    if (exporting?.id === data.id) exporting.abort.abort();
    const waiting = queued.findIndex((command) => command.type === 'export' && command.request.id === data.id);
    if (waiting >= 0) {
      queued.splice(waiting, 1);
      post({ type: 'export-error', id: data.id, message: 'Render export stopped.', aborted: true });
    }
  } else if (exporting) {
    // A still converges on one committed scene: commit nothing until it ends.
    queueBehindStill(queued, data);
  } else {
    void handle(data);
  }
};

async function handle(data: PhotorealWorkerCommand): Promise<void> {
  if (failed) return;
  try {
    switch (data.type) {
      case 'init':
        await initialize(data.canvas);
        break;
      case 'scene':
        if (engine) {
          const { anchor, bounds } = data.scene;
          scene = { anchor, bounds };
          imageReady = false;
          lastPresented = null;
          snapshotReady = false;
          sceneReplaced = true;
          // One scene object, meshes replaced in place: MuTracer then builds
          // only the added meshes' BLASes. A new object is a full scene switch.
          engine.scene ??= { meshes: [], lights: [environment.light], background: [0, 0, 0, 0] };
          engine.scene.meshes = [...meshes.update(data.scene), ...environment.meshesFor(data.scene)];
        }
        break;
      case 'hdri':
        hdri = data.hdri;
        break;
      case 'display':
        if (engine && loop) {
          Object.assign(engine.display, photorealDisplaySettings(data.settings));
          // A still replays lastView afterwards: keep its display settings current.
          if (lastView) lastView = { ...lastView, settings: data.settings };
          if (finishedRevision === revision && finishedRevision > 0) engine.display.present(loop.final);
        }
        break;
      case 'run':
        run(data.view);
        break;
      case 'pause':
        paused = true;
        loop?.stop();
        break;
      case 'capture':
        if (!engine || !imageReady || (!snapshotReady && !lastPresented)) {
          post({ type: 'captured', requestId: data.requestId, blob: null });
          break;
        }
        try {
          const blob = snapshotReady && snapshotCanvas
            ? await snapshotCanvas.convertToBlob({ type: 'image/png' })
            : await engine.display.toBlob(lastPresented!, { type: 'image/png' });
          post({ type: 'captured', requestId: data.requestId, blob });
        } catch (captureError) {
          post({
            type: 'captured',
            requestId: data.requestId,
            blob: null,
            error: captureError instanceof Error ? captureError.message : String(captureError),
          });
        }
        break;
      case 'export':
        await exportStill(data.request);
        break;
    }
  } catch (error) {
    fail(error);
  }
};
