/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import {
  notifyPhotorealFrame, photorealStats, registerPhotorealHost, startPhotoreal, stopPhotoreal,
} from './photoreal-host.js';
import type { PhotorealWorkerCommand, PhotorealWorkerEvent } from './photoreal-worker-protocol.js';

it('Render shows only the current completed worker view and preserves the raster geometry (#12386)', async (t) => {
  let animation: FrameRequestCallback | undefined;
  t.mock.method(globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
    animation = callback;
    return 1;
  });
  t.mock.method(HTMLCanvasElement.prototype, 'transferControlToOffscreen', () => ({}));
  const commands: PhotorealWorkerCommand[] = [];
  let terminated = false;
  let resolveWorker!: (worker: TestWorker) => void;
  const workerCreated = new Promise<TestWorker>((resolve) => { resolveWorker = resolve; });
  class TestWorker {
    onmessage: ((event: MessageEvent<PhotorealWorkerEvent>) => void) | null = null;
    constructor() { resolveWorker(this); }
    postMessage(command: PhotorealWorkerCommand, transfer: Transferable[]): void {
      if (command.type === 'init') return;
      commands.push(structuredClone(command, { transfer }));
      if (command.type === 'scene') {
        for (const group of command.scene.groups) {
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
  let cameraX = 0;
  const renderer = Object.assign(Object.create(null) as Renderer, {
    getCanvas: () => raster,
    getScene: () => ({ iterateMeshData: () => [mesh, { ...mesh, expressId: 2 }], onGeometryChange: () => () => undefined }),
    getCamera: () => ({
      getActiveLensShift: () => 0,
      getPosition: () => ({ x: cameraX, y: 0, z: 2 }),
      getTarget: () => ({ x: 0, y: 0, z: 0 }),
      getUp: () => ({ x: 0, y: 1, z: 0 }),
      getFOV: () => Math.PI / 4,
      getProjectionMode: () => 'perspective',
      getOrthoSize: () => 2,
      getAspect: () => 1,
    }),
  });
  let frame = {} as RenderOptions;
  t.after(registerPhotorealHost(renderer, () => frame));
  const started = startPhotoreal();
  const worker = await workerCreated;
  frame = { hiddenIds: new Set([2]) } as RenderOptions;
  worker.reply({ type: 'ready' });
  await started;
  const scene = commands.find(({ type }) => type === 'scene');
  assert.equal(scene?.type, 'scene');
  assert.deepEqual(scene.scene.groups[0].indices, new Uint32Array([0, 1, 2]));
  assert.deepEqual(mesh.indices, new Uint32Array([0, 1, 2]));
  const overlay = document.querySelector<HTMLCanvasElement>('canvas[data-photoreal]');
  assert.ok(overlay);

  const firstRun = commands.find(command => command.type === 'run');
  assert.ok(firstRun);
  const first = firstRun.view.revision;
  cameraX = 1;
  worker.reply({ type: 'status', revision: first, status: 'finished' });
  assert.equal(overlay.style.opacity, '0', 'camera may move before the next animation frame');
  cameraX = 0;
  frame = { ...frame, environment: { sunDirection: [0, 0.8, 0.6] } } as RenderOptions;
  notifyPhotorealFrame();
  animation?.(500);
  const secondRun = commands.at(-1);
  assert.equal(secondRun?.type, 'run');
  assert.ok(secondRun.view.revision > first);
  worker.reply({ type: 'status', revision: first, status: 'finished' });
  assert.equal(overlay.style.opacity, '0');
  assert.equal(photorealStats()?.presentedSceneRevision, 0);

  worker.reply({ type: 'status', revision: secondRun.view.revision, status: 'finished' });
  assert.equal(overlay.style.opacity, '1');
  assert.equal(raster.style.opacity, '0');
  assert.equal(photorealStats()?.presentedSceneRevision, 1);
  stopPhotoreal();
  assert.equal(terminated, true);
  assert.equal(overlay.isConnected, false);
  assert.equal(raster.style.opacity, '');
});
