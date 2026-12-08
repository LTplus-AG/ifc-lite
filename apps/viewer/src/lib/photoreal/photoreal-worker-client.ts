/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import { isFreshGroup, type PhotorealSceneData } from './photoreal-scene.js';
import type {
  PhotorealWorkerCommand, PhotorealWorkerEvent, PhotorealWorkerUpdate, PhotorealWorkerView,
} from './photoreal-worker-protocol.js';

// GPU adapter or pipeline initialization can stop responding without an error event.
const READY_TIMEOUT_MS = 30_000;

export class PhotorealWorkerClient {
  readonly ready: Promise<void>;
  private readonly worker: Worker;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  private rejectReady: ((error: Error) => void) | null = null;
  private nextCaptureId = 1;
  private readonly pendingCaptures = new Map<number, { resolve: (blob: Blob | null) => void; reject: (error: Error) => void }>();

  constructor(
    overlay: HTMLCanvasElement,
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
        clearTimeout(this.readyTimer);
        this.rejectCaptures(error);
        if (this.rejectReady) {
          this.rejectReady(error);
          this.rejectReady = null;
        } else {
          onError(error);
        }
      };
      this.worker.onmessage = ({ data }: MessageEvent<PhotorealWorkerEvent>) => {
        if (data.type === 'ready') {
          clearTimeout(this.readyTimer);
          this.rejectReady = null;
          resolve();
        } else if (data.type === 'error') {
          fail(new Error(data.message));
        } else if (data.type === 'captured') {
          const pending = this.pendingCaptures.get(data.requestId);
          if (pending) {
            this.pendingCaptures.delete(data.requestId);
            if (data.error) pending.reject(new Error(data.error));
            else pending.resolve(data.blob);
          }
        } else {
          onUpdate(data);
        }
      };
      this.worker.onerror = (event) => {
        event.preventDefault();
        fail(new Error(event.message || 'Render worker could not start or stopped unexpectedly.'));
      };
      this.worker.onmessageerror = () => fail(new Error('Render worker message could not be read.'));
      this.readyTimer = setTimeout(() => fail(new Error('Render worker initialization timed out.')), READY_TIMEOUT_MS);
      try {
        this.post({ type: 'init', canvas }, [canvas]);
      } catch (error) {
        this.worker.terminate();
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  setScene(scene: PhotorealSceneData): void {
    // The collector owns these fresh arrays. The raster renderer's source
    // buffers and the scene metadata remain available on the main thread.
    // Retained groups carry no arrays: the worker holds their meshes.
    const transfer = new Set<ArrayBuffer>();
    for (const { positions, normals, indices } of scene.groups.filter(isFreshGroup)) {
      for (const { buffer } of [positions, normals, indices]) {
        if (buffer instanceof ArrayBuffer) transfer.add(buffer);
      }
    }
    this.post({ type: 'scene', scene }, [...transfer]);
  }

  setHdri(hdri: PhotorealHdri | null): void { this.post({ type: 'hdri', hdri }); }
  setDisplay(settings: PhotorealSettings): void { this.post({ type: 'display', settings }); }
  run(view: PhotorealWorkerView): void { this.post({ type: 'run', view }); }
  pause(): void { this.post({ type: 'pause' }); }

  capturePng(): Promise<Blob | null> {
    const requestId = this.nextCaptureId++;
    return new Promise<Blob | null>((resolve, reject) => {
      this.pendingCaptures.set(requestId, { resolve, reject });
      this.post({ type: 'capture', requestId });
    });
  }

  abortCaptures(): void {
    this.rejectCaptures(new DOMException('Render stopped', 'AbortError'));
  }

  private rejectCaptures(error: Error): void {
    for (const pending of this.pendingCaptures.values()) pending.reject(error);
    this.pendingCaptures.clear();
  }

  dispose(): void {
    // Termination also cancels in-flight initialization or a synchronous BVH
    // upload. The canvas and dedicated GPU device live in the worker realm.
    clearTimeout(this.readyTimer);
    this.worker.terminate();
    this.rejectCaptures(new DOMException('Render stopped', 'AbortError'));
    this.rejectReady?.(new DOMException('Render start cancelled', 'AbortError'));
    this.rejectReady = null;
  }

  private post(message: PhotorealWorkerCommand, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }
}
