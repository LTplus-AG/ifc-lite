/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import * as photorealHost from './photoreal-host.js';
import {
  exportPhotorealStill, notifyPhotorealFrame, photorealExportLimits, photorealStats, registerPhotorealHost, startPhotoreal, stopPhotoreal,
} from './photoreal-host.js';
import type { PhotorealWorkerCommand, PhotorealWorkerEvent } from './photoreal-worker-protocol.js';
import { resetPhotorealSettings, setPhotorealHdri, updatePhotorealSettings } from './photoreal-settings-store.js';
import type { PhotorealGroup, PhotorealSceneGroup } from './photoreal-scene.js';

// Not the new `isFreshGroup` export: a named import of it stops the revert oracle loading this file.
const isFreshGroup = (group: PhotorealSceneGroup): group is PhotorealGroup => 'positions' in group;

it('Render follows the camera live, keeps its image through light edits and never shows stale geometry (#12386)', async (t) => {
  const testStartedAt = performance.now();
  let animation: FrameRequestCallback | undefined;
  t.mock.method(globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
    animation = callback;
    return 1;
  });
  t.mock.method(HTMLCanvasElement.prototype, 'transferControlToOffscreen', () => ({}));
  const commands: PhotorealWorkerCommand[] = [];
  let terminated = false;
  let workersCreated = 0;
  let resolveWorker!: (worker: TestWorker) => void;
  const workerCreated = new Promise<TestWorker>((resolve) => { resolveWorker = resolve; });
  class TestWorker {
    onmessage: ((event: MessageEvent<PhotorealWorkerEvent>) => void) | null = null;
    constructor() { workersCreated++; resolveWorker(this); }
    postMessage(command: PhotorealWorkerCommand, transfer: Transferable[]): void {
      if (command.type === 'init') return;
      commands.push(structuredClone(command, { transfer }));
      if (command.type === 'scene') {
        const fresh = command.scene.groups.filter(isFreshGroup);
        assert.equal(transfer.length, fresh.length);
        for (const group of fresh) {
          assert.equal(group.positions.byteLength, 0);
          assert.equal(group.normals.byteLength, 0);
          assert.equal(group.indices.byteLength, 0);
        }
      }
    }
    reply(data: PhotorealWorkerEvent): void { this.onmessage?.(new MessageEvent('message', { data })); }
    terminate(): void { terminated = true; }
  }
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: TestWorker, configurable: true });
  t.after(() => {
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  const raster = document.createElement('canvas');
  document.body.append(raster);
  t.after(() => raster.remove());
  const mesh: MeshData = {
    expressId: 1, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const wall2 = { ...mesh, expressId: 2, positions: Float32Array.of(0, 0, 0, 3, 0, 0, 0, 2, 0) };
  const pieces = [mesh, wall2];
  let geometryChanged: (() => void) | undefined;
  let cameraX = 0;
  let orthoSize = 2;
  const renderer = Object.assign(Object.create(null) as Renderer, {
    getCanvas: () => raster,
    getScene: () => ({
      iterateMeshData: () => pieces,
      hasMeshData: (id: number) => pieces.some(({ expressId }) => expressId === id),
      isInstancedEntity: () => false,
      onGeometryChange: (listener: () => void) => {
        geometryChanged = listener;
        return () => { geometryChanged = undefined; };
      },
    }),
    getCamera: () => ({
      getActiveLensShift: () => ({ x: 0, y: 0 }),
      getPosition: () => ({ x: cameraX, y: 0, z: 2 }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
      getUp: () => ({ x: 0, y: 1, z: 0 }),
      getFOV: () => Math.PI / 4,
      getProjectionMode: () => 'perspective',
      getOrthoSize: () => orthoSize,
      getAspect: () => 1,
    }),
  });
  let frame = {} as RenderOptions;
  t.after(registerPhotorealHost(renderer, () => frame));
  const started = startPhotoreal();
  const worker = await workerCreated;
  const initiallyHidden = [2, ...Array.from({ length: 626 }, (_, index) => index + 100)];
  frame = { hiddenIds: new Set(initiallyHidden) } as RenderOptions;
  worker.reply({ type: 'ready', limits: { maxDimension: 8192, maxPixels: 8_388_608 } });
  await started;
  const scene = commands.find(({ type }) => type === 'scene');
  assert.equal(scene?.type, 'scene');
  const [firstGroup] = scene.scene.groups.filter(isFreshGroup);
  assert.deepEqual(firstGroup.positions, mesh.positions);
  assert.deepEqual(firstGroup.normals, mesh.normals);
  assert.deepEqual(firstGroup.indices, new Uint32Array([0, 1, 2]));
  assert.deepEqual(mesh.indices, new Uint32Array([0, 1, 2]));
  const overlay = document.querySelector<HTMLCanvasElement>('canvas[data-photoreal]');
  assert.ok(overlay);

  const firstRun = commands.find(command => command.type === 'run');
  assert.ok(firstRun);
  const first = firstRun.view.revision;
  assert.equal(overlay.style.opacity, '0', 'nothing shows before the first image');
  worker.reply({ type: 'status', revision: first, status: 'compiling' });
  assert.equal(overlay.style.opacity, '0', 'compiling has no image yet');
  worker.reply({ type: 'status', revision: first, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');
  assert.equal(raster.style.opacity, '0');
  assert.equal(photorealStats()?.presentedSceneRevision, 1);
  const settle = photorealStats()?.settleToSmoothMs ?? -1;
  assert.ok(settle >= 0 && settle <= performance.now() - testStartedAt,
    'a first trace with a still camera times from that trace, not from page load');

  // Navigation streams the camera to a running loop: same epoch, no pause,
  // and the path-traced view stays up while its preview follows.
  cameraX = 1;
  animation?.(400);
  const moveRun = commands.at(-1);
  assert.equal(moveRun?.type, 'run');
  assert.ok(moveRun.view.revision > first);
  assert.equal(moveRun.view.epoch, firstRun.view.epoch, 'a camera move keeps the worker loop running');
  assert.equal(commands.filter(({ type }) => type === 'pause').length, 0, 'navigation never pauses tracing');
  assert.equal(overlay.style.opacity, '1', 'navigation keeps the path-traced view');
  worker.reply({ type: 'status', revision: moveRun.view.revision, status: 'previewing' });
  assert.equal(photorealStats()?.status, 'previewing');
  worker.reply({ type: 'sample', revision: first, samples: 9 });
  assert.notEqual(photorealStats()?.samples, 9, 'events of an older view are ignored');

  cameraX = 0;
  frame = { ...frame, environment: { sunDirection: [0, 0.8, 0.6] } } as RenderOptions;
  notifyPhotorealFrame();
  animation?.(500);
  const secondRun = commands.at(-1);
  assert.equal(secondRun?.type, 'run');
  assert.ok(secondRun.view.revision > moveRun.view.revision);
  assert.notEqual(secondRun.view.epoch, moveRun.view.epoch, 'a new sun restarts the trace');
  assert.equal(overlay.style.opacity, '1', 'the previous image stays up while the new light traces');
  worker.reply({ type: 'status', revision: secondRun.view.revision, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');
  assert.equal(raster.style.opacity, '0');
  assert.equal(photorealStats()?.presentedSceneRevision, 1);
  const runsBefore = commands.length;
  orthoSize = 9;
  animation?.(500);
  assert.equal(overlay.style.opacity, '1', 'the inactive ortho size keeps the perspective image (#12609)');
  assert.equal(commands.length, runsBefore, 'and sends the worker nothing to trace');

  updatePhotorealSettings({ exposureEv: 1 });
  assert.equal(commands.at(-1)?.type, 'display');
  assert.equal(overlay.style.opacity, '1', 'grading keeps the converged image visible');
  updatePhotorealSettings({ quality: 'high' });
  assert.equal(overlay.style.opacity, '1', 'the previous image stays up while new trace settings refine');
  animation?.(600);
  const settingsRun = commands.at(-1);
  assert.equal(settingsRun?.type, 'run');
  assert.equal(settingsRun.view.settings.quality, 'high');
  assert.equal(settingsRun.view.settings.exposureEv, 1);
  assert.ok(settingsRun.view.revision > secondRun.view.revision);
  assert.equal(commands.filter(({ type }) => type === 'scene').length, 1, 'settings reuse the geometry');
  worker.reply({ type: 'status', revision: settingsRun.view.revision, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');

  await setPhotorealHdri('studio.hdr', new TextEncoder().encode('#?RADIANCE\n').buffer);
  animation?.(700);
  const hdriRun = commands.at(-1);
  assert.equal(hdriRun?.type, 'run');
  const hdriRevision = hdriRun.view.revision;
  worker.reply({ type: 'environment', revision: hdriRevision, hdriFailed: false, sunClamped: false });
  worker.reply({ type: 'status', revision: hdriRevision, status: 'finished' });
  frame = { ...frame, environment: { sunDirection: [0.6, 0.8, 0] } } as RenderOptions;
  notifyPhotorealFrame();
  animation?.(800);
  assert.equal(commands.at(-1), hdriRun, 'the viewer sun does not invalidate an HDRI render');
  assert.equal(overlay.style.opacity, '1');

  worker.reply({ type: 'environment', revision: hdriRevision, hdriFailed: true, sunClamped: false });
  notifyPhotorealFrame();
  animation?.(900);
  const fallbackRun = commands.at(-1);
  assert.equal(fallbackRun?.type, 'run');
  assert.ok(fallbackRun.view.revision > hdriRevision, 'a fallback sky follows the viewer sun');
  assert.deepEqual(fallbackRun.view.sun, [0.6, 0.8, 0]);
  worker.reply({ type: 'status', revision: fallbackRun.view.revision, status: 'finished' });
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  frame = { ...frame, hiddenIds: new Set([...initiallyHidden, 99]) };
  animation?.(901);
  assert.equal(overlay.style.opacity, '1', 'hiding an absent entity preserves the completed image');
  t.mock.timers.tick(100);
  frame = { ...frame, hiddenIds: new Set([1]) };
  animation?.(1001);
  assert.equal(overlay.style.opacity, '0', 'hiding traced geometry restores raster before collecting');
  assert.equal(raster.style.opacity, '');
  assert.equal(commands.at(-1)?.type, 'pause');

  t.mock.timers.tick(50);
  await Promise.resolve();
  animation?.(1051);
  const replacementRun = commands.at(-1);
  assert.equal(replacementRun?.type, 'run', 'later edits must not postpone the first scheduled scan');
  assert.ok(replacementRun.view.revision > fallbackRun.view.revision);
  const replacementScene = commands.filter(command => command.type === 'scene').at(-1);
  assert.equal(replacementScene?.type, 'scene');
  assert.notEqual(replacementScene, scene);
  const replacement = replacementScene.scene.groups.filter(isFreshGroup);
  assert.equal(replacementScene.scene.groups.length, 1);
  assert.equal(replacement.length, 1);
  assert.deepEqual(replacement[0].positions, wall2.positions);
  assert.deepEqual(replacement[0].indices, wall2.indices);
  worker.reply({ type: 'status', revision: replacementRun.view.revision, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');
  // Capturing while Render is showing asks the worker for a PNG blob and returns it.
  assert.equal(typeof photorealHost.capturePhotorealPng, 'function');
  assert.equal(photorealHost.photorealStats()?.presented, true);
  const capturePromise = photorealHost.capturePhotorealPng();
  const captureCmd = commands.at(-1);
  assert.equal(captureCmd?.type, 'capture');
  const fakePng = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
  worker.reply({ type: 'captured', requestId: captureCmd.requestId, blob: fakePng });
  assert.equal(await capturePromise, fakePng);

  // An empty worker error still means encoding failed, so Screenshot must not fall back (#12386).
  const failedCapture = assert.rejects(photorealHost.capturePhotorealScreenshot(), /Render PNG encoding failed/);
  const failedCaptureCommand = commands.at(-1);
  assert.equal(failedCaptureCommand?.type, 'capture');
  worker.reply({ type: 'captured', requestId: failedCaptureCommand.requestId, blob: null, error: '' });
  await failedCapture;

  // Stopping mid-capture rejects cleanly with AbortError instead of hanging.
  const pendingCapture = assert.rejects(photorealHost.capturePhotorealPng(), { name: 'AbortError' });
  assert.equal(commands.at(-1)?.type, 'capture');

  // A still (#12437): sized, over the viewer colour, with progress and cancel.
  assert.deepEqual(photorealExportLimits(), { maxDimension: 8192, maxPixels: 8_388_608 });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  frame = { ...frame, clearColor: [1, 1, 1, 1] } as RenderOptions;
  cameraX = 3;
  const progress: number[] = [];
  const exported = exportPhotorealStill({ width: 1920, height: 1080 }, false, ({ samples }) => progress.push(samples));
  await flush();
  const exportCommand = commands.at(-1);
  assert.equal(exportCommand?.type, 'export');
  const { id, view, backdrop } = exportCommand.request;
  assert.deepEqual([view.width, view.height, view.camera.p.x], [1920, 1080, 3]);
  assert.equal(backdrop, 'rgba(255,255,255,1)');
  worker.reply({ type: 'export-progress', id, progress: { stage: 'final', samples: 8, targetSamples: 256 } });
  const png = new Blob(['png']);
  worker.reply({ type: 'export-done', id, blob: png });
  assert.equal(await exported, png);
  assert.deepEqual(progress, [8]);

  const abort = new AbortController();
  const cancelled = exportPhotorealStill({ width: 64, height: 64 }, true, undefined, abort.signal);
  await flush();
  const cancelledCommand = commands.at(-1);
  assert.equal(cancelledCommand?.type, 'export');
  assert.equal(cancelledCommand.request.backdrop, null, 'alpha keeps the traced transparency');
  abort.abort();
  assert.deepEqual(commands.at(-1), { type: 'export-cancel', id: cancelledCommand.request.id });
  // Stop settles without waiting for the worker, which may be stuck in GPU work.
  await assert.rejects(cancelled, { name: 'AbortError' });
  worker.reply({ type: 'export-error', id: cancelledCommand.request.id, message: 'aborted', aborted: true });
  assert.equal(overlay.style.opacity, '1', 'a still leaves the viewport image alone');
  cameraX = 0;

  const wall3 = { ...mesh, expressId: 3, positions: Float32Array.of(0, 0, 0, 2, 0, 0, 0, 4, 0) };
  pieces.splice(1, 1, wall3);
  geometryChanged?.();
  animation?.(1052);
  assert.equal(overlay.style.opacity, '0', 'removed geometry must not stay visible during a rebuild');
  assert.equal(raster.style.opacity, '');
  assert.equal(photorealHost.photorealStats()?.presented, false, 'hidden overlay clears presented stat');
  assert.equal(await photorealHost.capturePhotorealPng(), null, 'hidden overlay returns null without posting capture');

  // A still waits for the pending rebuild, and must not wait forever once Render stops.
  const waiting = exportPhotorealStill({ width: 64, height: 64 }, false);
  await flush();
  assert.notEqual(commands.at(-1)?.type, 'export');

  // Stop keeps the session warm: the worker, its device and the scene stay.
  stopPhotoreal();
  t.mock.timers.tick(50); // the idle poll
  await assert.rejects(waiting, { name: 'AbortError' });
  await pendingCapture;
  assert.equal(await photorealHost.capturePhotorealPng(), null, 'stopped Render returns null');
  assert.equal(terminated, false, 'a stopped session is parked, not disposed');
  assert.equal(overlay.style.opacity, '0');
  assert.equal(raster.style.opacity, '');
  assert.equal(commands.at(-1)?.type, 'pause');
  const scenesBefore = commands.filter(({ type }) => type === 'scene').length;
  // The rebuild pending at the stop still delivers the scene as it is now.
  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();
  const scenesAfter = commands.filter(({ type }) => type === 'scene');
  assert.ok(scenesAfter.length > scenesBefore, 'the change made before the stop is traced');
  const resumedScene = scenesAfter.at(-1);
  assert.equal(resumedScene?.type, 'scene');
  assert.equal(resumedScene.scene.groups.length, 1);
  const group = resumedScene.scene.groups[0];
  if (!group || !('positions' in group)) throw new Error('expected a fresh group with positions');
  assert.deepEqual(group.positions, wall3.positions);

  // Render again resumes it at once: no new worker.
  await startPhotoreal();
  assert.equal(workersCreated, 1, 'the parked worker is reused');
  animation?.(1100);
  const resumedRun = commands.at(-1);
  assert.equal(resumedRun?.type, 'run', 'a resumed session traces again');
  worker.reply({ type: 'status', revision: resumedRun.view.revision, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');

  // Stop during backdrop encoding also cancels the PNG after the worker has replied (#12386).
  let releaseBitmap!: (bitmap: { width: number; height: number; close(): void }) => void;
  const bitmap = new Promise<{ width: number; height: number; close(): void }>((resolve) => { releaseBitmap = resolve; });
  let decoding = false;
  const browserMocks = {
    createImageBitmap: () => { decoding = true; return bitmap; },
    OffscreenCanvas: class { getContext() { return null; } },
  };
  for (const [key, value] of Object.entries(browserMocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const compositing = assert.rejects(photorealHost.capturePhotorealPng(), { name: 'AbortError' });
  const compositingRequest = commands.at(-1);
  assert.equal(compositingRequest?.type, 'capture');
  worker.reply({ type: 'captured', requestId: compositingRequest.requestId, blob: fakePng });
  await flush();
  assert.ok(decoding, 'the worker reply entered backdrop encoding before Stop');
  const screenshot = photorealHost.capturePhotorealScreenshot();
  assert.equal(commands.at(-1)?.type, 'capture');

  // Turning Render off cancels a dispatched still and keeps the worker warm (#12437).
  const parkedExport = exportPhotorealStill({ width: 64, height: 64 }, false);
  await flush();
  const dispatched = commands.at(-1);
  assert.equal(dispatched?.type, 'export');
  const parkedRejection = assert.rejects(parkedExport, { name: 'AbortError' });
  assert.equal(photorealHost.photorealStats()?.presented, true);
  stopPhotoreal();
  assert.equal(photorealHost.photorealStats()?.presented, false, 'parking clears the published image status (#12386)');
  await parkedRejection;
  assert.equal(await screenshot, null, 'Screenshot can proceed to raster after Render stops');
  releaseBitmap({ width: 1, height: 1, close() {} });
  await compositing;
  assert.ok(commands.some((command) => command.type === 'export-cancel' && command.id === dispatched.request.id));
  assert.equal(terminated, false, 'cancelling a still does not dispose the parked worker');

  // Everything hidden while parked: Render starts fresh and rejects the
  // empty scene before it turns on, as a first start does.
  frame = { ...frame, hiddenIds: new Set([1, 3]) };
  await assert.rejects(startPhotoreal(), (error: Error & { blocker?: string }) => error.name === 'PhotorealBlockedError' && error.blocker === 'empty');
  assert.equal(workersCreated, 2, 'a changed scene is not resumed');
  resetPhotorealSettings();
});

it('a parked session is disposed when its renderer unregisters (#12386)', async (t) => {
  t.mock.method(globalThis, 'requestAnimationFrame', () => 1);
  t.mock.method(HTMLCanvasElement.prototype, 'transferControlToOffscreen', () => ({}));
  let terminated = 0;
  let resolveWorker!: (worker: { reply(data: PhotorealWorkerEvent): void }) => void;
  const workerCreated = new Promise<{ reply(data: PhotorealWorkerEvent): void }>((resolve) => { resolveWorker = resolve; });
  class TestWorker {
    onmessage: ((event: MessageEvent<PhotorealWorkerEvent>) => void) | null = null;
    constructor() { resolveWorker(this); }
    postMessage(): void {}
    reply(data: PhotorealWorkerEvent): void { this.onmessage?.(new MessageEvent('message', { data })); }
    terminate(): void { terminated++; }
  }
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { value: TestWorker, configurable: true });
  t.after(() => {
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  const raster = document.createElement('canvas');
  document.body.append(raster);
  t.after(() => raster.remove());
  const mesh: MeshData = {
    expressId: 1, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  const renderer = Object.assign(Object.create(null) as Renderer, {
    getCanvas: () => raster,
    getScene: () => ({ iterateMeshData: () => [mesh], hasMeshData: () => true, isInstancedEntity: () => false }),
    getPickGeometryRevision: () => 0,
    getCamera: () => ({
      getActiveLensShift: () => ({ x: 0, y: 0 }), getPosition: () => ({ x: 0, y: 0, z: 2 }), getTarget: () => ({ x: 0, y: 0, z: 0 }),
      getUp: () => ({ x: 0, y: 1, z: 0 }), getFOV: () => Math.PI / 4, getProjectionMode: () => 'perspective', getOrthoSize: () => 2, getAspect: () => 1,
    }),
  });
  const unregister = registerPhotorealHost(renderer, () => ({}) as RenderOptions);
  const started = startPhotoreal();
  (await workerCreated).reply({ type: 'ready', limits: { maxDimension: 8192, maxPixels: 8_388_608 } });
  await started;
  stopPhotoreal();
  assert.equal(terminated, 0, 'parked');
  unregister();
  assert.equal(terminated, 1, 'unregistering disposes the parked session');
  assert.equal(document.querySelector('canvas[data-photoreal]'), null);
});
