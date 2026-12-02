/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PhotorealSceneData } from './photoreal-scene.js';
import type {
  PhotorealWorkerCommand, PhotorealWorkerEvent, PhotorealWorkerUpdate, PhotorealWorkerView,
} from './photoreal-worker-protocol.js';

export class PhotorealWorkerClient {
  readonly ready: Promise<void>;
  private readonly worker: Worker;
  private rejectReady: ((error: Error) => void) | null = null;

  constructor(
    overlay: HTMLCanvasElement,
    maxSamples: number,
    onUpdate: (update: PhotorealWorkerUpdate) => void,
    onError: (error: Error) => void,
  ) {
    if (typeof Worker === 'undefined' || typeof overlay.transferControlToOffscreen !== 'function') {
      throw new Error('Render mode requires OffscreenCanvas and Web Workers.');
    }
    const canvas = overlay.transferControlToOffscreen();
    this.worker = new Worker(new URL('./photoreal-render.worker.ts', import.meta.url), { type: 'module' });
    this.ready = new Promise<void>((resolve, reject) => {
      this.rejectReady = reject;
      const fail = (error: Error) => {
        if (this.rejectReady) {
          this.rejectReady(error);
          this.rejectReady = null;
        } else {
          onError(error);
        }
      };
      this.worker.onmessage = ({ data }: MessageEvent<PhotorealWorkerEvent>) => {
        if (data.type === 'ready') {
          this.rejectReady = null;
          resolve();
        } else if (data.type === 'error') {
          fail(new Error(data.message));
        } else {
          onUpdate(data);
        }
      };
      this.worker.onerror = (event) => {
        event.preventDefault();
        fail(new Error(event.message || 'Render worker could not start or stopped unexpectedly.'));
      };
      this.worker.onmessageerror = () => fail(new Error('Render worker message could not be read.'));
      try {
        this.post({ type: 'init', canvas, maxSamples }, [canvas]);
      } catch (error) {
        this.worker.terminate();
        reject(error);
        this.rejectReady = null;
      }
    });
  }

  setScene(scene: PhotorealSceneData): void {
    // The collector owns these fresh arrays. The raster renderer's source
    // buffers and the scene metadata remain available on the main thread.
    const transfer = scene.groups.flatMap(({ positions, normals, indices }) =>
      [positions.buffer, normals.buffer, indices.buffer]).filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);
    this.post({ type: 'scene', scene }, transfer);
  }

  run(view: PhotorealWorkerView): void { this.post({ type: 'run', view }); }
  pause(): void { this.post({ type: 'pause' }); }

  dispose(): void {
    // Termination also cancels in-flight initialization or a synchronous BVH
    // upload. The canvas and dedicated GPU device live in the worker realm.
    this.worker.terminate();
    this.rejectReady?.(new DOMException('Render start cancelled', 'AbortError'));
    this.rejectReady = null;
  }

  private post(message: PhotorealWorkerCommand, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }
}
