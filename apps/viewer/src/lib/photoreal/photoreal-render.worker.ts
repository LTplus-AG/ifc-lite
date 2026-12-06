/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Engine, RenderLoop } from '@meimu/mutracer';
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

const post = (message: PhotorealWorkerEvent) => self.postMessage(message);

let engine: Engine | null = null;
let loop: RenderLoop | null = null;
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

self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  fail(event.reason);
});

async function initialize(canvas: OffscreenCanvas): Promise<void> {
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
  loop = new RenderLoop(engine, {
    preview: false,
    final: { denoiser: { type: 'oidn' } },
  });
  loop.on('status', ({ status }) => {
    if (status === 'error') {
      fail(loop?.lastError ?? engine?.lastError ?? new Error('Render mode stopped: tracing failed'));
    } else {
      if (status === 'finished') {
        finishedRevision = revision;
        loop?.stop();
      }
      post({ type: 'status', revision, status });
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
  if (view.revision !== revision) {
    loop.stop();
    const resized = view.width !== lastView?.width || view.height !== lastView?.height;
    if (resized) engine.display.setSize(view.width, view.height);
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
  } else if (finishedRevision === revision) {
    // A pause can finish its last in-flight work without emitting a fresh
    // status transition when the viewer comes back to the identical view.
    post({ type: 'status', revision, status: 'finished' });
    return;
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
      case 'export':
        await exportStill(data.request);
        break;
    }
  } catch (error) {
    fail(error);
  }
};
