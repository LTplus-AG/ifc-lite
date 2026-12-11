/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PhotorealSettings } from './photoreal-settings.js';
import type { PhotorealHdri } from './photoreal-settings-store.js';
import { isFreshGroup, type PhotorealSceneData } from './photoreal-scene.js';
import type { PhotorealExportLimits } from './photoreal-export-size.js';
import type {
  PhotorealExportEvent, PhotorealExportProgress, PhotorealExportRequest,
  PhotorealWorkerCommand, PhotorealWorkerEvent, PhotorealWorkerUpdate, PhotorealWorkerView,
} from './photoreal-worker-protocol.js';

interface PendingExport {
  resolve: (blob: Blob) => void;
  reject: (error: Error) => void;
  onProgress: (progress: PhotorealExportProgress) => void;
}

// GPU adapter or pipeline initialization can stop responding without an error event.
const READY_TIMEOUT_MS = 30_000;

export class PhotorealWorkerClient {
  readonly ready: Promise<void>;
  /** The worker device's limits for a still; set once ready. */
  limits: PhotorealExportLimits | null = null;
  private readonly worker: Worker;
  private readonly exports = new Map<number, PendingExport>();
  private nextExportId = 1;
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
        this.failExports(error);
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
          this.limits = data.limits;
          resolve();
        } else if (data.type === 'error') {
          fail(new Error(data.message));
        } else if (data.type === 'captured') {
          const pending = this.pendingCaptures.get(data.requestId);
          if (pending) {
            this.pendingCaptures.delete(data.requestId);
            if (data.error !== undefined) pending.reject(new Error(data.error || 'Render PNG encoding failed.'));
            else pending.resolve(data.blob);
          }
        } else if (data.type === 'export-progress' || data.type === 'export-done' || data.type === 'export-error') {
          this.onExport(data);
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

  /** Render one still; aborting `signal` cancels it in the worker. */
  exportStill(
    request: Omit<PhotorealExportRequest, 'id'>,
    onProgress: (progress: PhotorealExportProgress) => void,
    signal?: AbortSignal,
  ): Promise<Blob> {
    signal?.throwIfAborted();
    const id = this.nextExportId++;
    return new Promise<Blob>((resolve, reject) => {
      // Settle here: a worker stuck in GPU work would otherwise hold Stop
      // until it replies, and its late reply finds nothing pending.
      const cancel = () => {
        this.post({ type: 'export-cancel', id });
        this.exports.get(id)?.reject(new DOMException('Render export stopped.', 'AbortError'));
        this.exports.delete(id);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const settle = () => signal?.removeEventListener('abort', cancel);
      this.exports.set(id, {
        resolve: (blob) => { settle(); resolve(blob); },
        reject: (error) => { settle(); reject(error); },
        onProgress,
      });
      this.post({ type: 'export', request: { ...request, id } });
    });
  }

  private onExport(event: PhotorealExportEvent): void {
    const pending = this.exports.get(event.id);
    if (!pending) return;
    if (event.type === 'export-progress') {
      pending.onProgress(event.progress);
      return;
    }
    this.exports.delete(event.id);
    if (event.type === 'export-done') pending.resolve(event.blob);
    else pending.reject(event.aborted ? new DOMException(event.message, 'AbortError') : new Error(event.message));
  }

  private failExports(error: Error): void {
    for (const pending of this.exports.values()) pending.reject(error);
    this.exports.clear();
  }

  dispose(): void {
    // Termination also cancels in-flight initialization or a synchronous BVH
    // upload. The canvas and dedicated GPU device live in the worker realm.
    clearTimeout(this.readyTimer);
    this.worker.terminate();
    this.rejectCaptures(new DOMException('Render stopped', 'AbortError'));
    this.failExports(new DOMException('Render mode stopped', 'AbortError'));
    this.rejectReady?.(new DOMException('Render start cancelled', 'AbortError'));
    this.rejectReady = null;
  }

  private post(message: PhotorealWorkerCommand, transfer: Transferable[] = []): void {
    this.worker.postMessage(message, transfer);
  }
}
