/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Engine, RenderLoop } from '@meimu/mutracer';
import { applyViewerCamera } from './photoreal-camera.js';
import { PhotorealMeshes } from './photoreal-meshes.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { PhotorealCamera } from './photoreal-projection.js';
import { PhotorealEnvironment } from './photoreal-environment.js';
import { photorealDisplaySettings, photorealRenderSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import { photorealLoopSettingsKey, photorealRunOutcome } from './photoreal-run-outcome.js';
import type { PhotorealWorkerCommand, PhotorealWorkerEvent, PhotorealWorkerView } from './photoreal-worker-protocol.js';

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
let hdri: PhotorealHdri | null = null;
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
  post({ type: 'ready' });
}

function run(view: PhotorealWorkerView): void {
  if (!engine || !loop || !scene || !engine.scene) return;
  if (view.revision !== revision) {
    loop.stop();
    const resized = view.width !== lastView?.width || view.height !== lastView?.height;
    if (resized) engine.display.setSize(view.width, view.height);
    const environmentChanged = environment.apply(engine.scene, view.settings, view.sun, hdri);
    applyViewerCamera(view.camera, scene.anchor, scene.bounds, camera, view.settings);
    const nextSettingsKey = photorealLoopSettingsKey(view.settings);
    const sameLoopSettings = nextSettingsKey === settingsKey;
    settingsKey = nextSettingsKey;
    Object.assign(loop.final, photorealRenderSettings(view.settings));
    Object.assign(engine.display, photorealDisplaySettings(view.settings));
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

self.onmessage = async ({ data }: MessageEvent<PhotorealWorkerCommand>) => {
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
          if (finishedRevision === revision && finishedRevision > 0) engine.display.present(loop.final);
        }
        break;
      case 'run':
        run(data.view);
        break;
      case 'pause':
        loop?.stop();
        break;
    }
  } catch (error) {
    fail(error);
  }
};
