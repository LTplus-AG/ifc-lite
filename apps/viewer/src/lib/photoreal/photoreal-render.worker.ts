/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Camera, Engine, EnvironmentLight, ProceduralSky, RenderLoop } from '@meimu/mutracer';
import { applyViewerCamera } from './photoreal-camera.js';
import { photorealMeshes } from './photoreal-meshes.js';
import type { PhotorealSceneData } from './photoreal-scene.js';
import { rotationYMatrix } from './photoreal-sun.js';
import type { PhotorealWorkerCommand, PhotorealWorkerEvent, PhotorealWorkerView } from './photoreal-worker-protocol.js';

const post = (message: PhotorealWorkerEvent) => self.postMessage(message);

let engine: Engine | null = null;
let loop: RenderLoop | null = null;
let scene: Pick<PhotorealSceneData, 'anchor' | 'bounds'> | null = null;
let revision = 0;
let finishedRevision = 0;
let lastView: PhotorealWorkerView | null = null;
let failed = false;
const camera = new Camera({ projection: 'perspective', fov: 45, near: 0.05, far: 100_000 });
const sky = new ProceduralSky({ resolution: [2048, 1024] });
const skyLight = new EnvironmentLight({ map: sky });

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

async function initialize(canvas: OffscreenCanvas, maxSamples: number): Promise<void> {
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
    final: { maxSamples, bounces: 5, denoiser: { type: 'oidn' } },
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
  if (!engine || !loop || !scene) return;
  if (view.revision !== revision) {
    loop.stop();
    if (view.width !== lastView?.width || view.height !== lastView?.height) {
      engine.display.setSize(view.width, view.height);
    }
    if (view.sun.time !== lastView?.sun.time) sky.time = view.sun.time;
    if (view.sun.rotationY !== lastView?.sun.rotationY) skyLight.transform = rotationYMatrix(view.sun.rotationY);
    applyViewerCamera(view.camera, scene.anchor, scene.bounds, camera);
    // Commit before tagging events with the new revision. MuTracer invalidates
    // old samples and pending denoise work on commit.
    engine.update();
    revision = view.revision;
    lastView = view;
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
        await initialize(data.canvas, data.maxSamples);
        break;
      case 'scene':
        if (engine) {
          const { anchor, bounds } = data.scene;
          scene = { anchor, bounds };
          engine.scene = { meshes: photorealMeshes(data.scene), lights: [skyLight], background: [0, 0, 0, 0] };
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
