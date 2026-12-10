/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import {
  PDF_LIMITS,
  PdfAppearanceError,
  type PdfJob,
  type PdfJobResult,
  type PdfWorkerRequest,
  type PdfWorkerResponse,
} from './types.js';
import { oneShotWorkerRun } from '@/lib/workers/one-shot-worker';
export interface PdfWorker {
  onmessage: ((event: MessageEvent<PdfWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: PdfWorkerRequest): void;
  terminate(): void;
}
export interface PdfWorkerClient {
  run(
    source: Uint8Array,
    job: PdfJob,
    options?: { signal?: AbortSignal; password?: string },
  ): Promise<PdfJobResult>;
  cancel(): void;
  dispose(): void;
}
export function createPdfWorkerClient(
  options: { workerFactory?: () => PdfWorker; timeoutMs?: number } = {},
): PdfWorkerClient {
  const timeout = options.timeoutMs ?? PDF_LIMITS.timeoutMs;
  if (!Number.isFinite(timeout) || timeout <= 0)
    throw new PdfAppearanceError('budget', 'Invalid PDF job timeout.');
  const factory =
    options.workerFactory ??
    (() =>
      new Worker(new URL('./pdf.worker.ts', import.meta.url), {
        type: 'module',
      }));
  let sequence = 0,
    disposed = false,
    abortCurrent: (() => void) | undefined;
  const cancelled = () =>
    new PdfAppearanceError('cancelled', 'PDF import cancelled.');
  return {
    cancel() {
      abortCurrent?.();
    },
    dispose() {
      disposed = true;
      abortCurrent?.();
    },
    run(source, job, { signal, password } = {}) {
      abortCurrent?.();
      if (disposed || signal?.aborted) return Promise.reject(cancelled());
      if (!source.length || source.length > PDF_LIMITS.maxBytes)
        return Promise.reject(
          new PdfAppearanceError(
            'budget',
            'Choose a PDF no larger than 64 MiB.',
          ),
        );
      const id = ++sequence;
      return oneShotWorkerRun<PdfWorker, PdfWorkerResponse, PdfJobResult>({
        createWorker: factory,
        signal,
        timeoutMs: timeout,
        registerCancel: (cancel) => { abortCurrent = cancel; },
        onSettle: () => { if (id === sequence) abortCurrent = undefined; },
        createAbortError: cancelled,
        createStartError: (error) => new PdfAppearanceError('unsupported', `Cannot start PDF worker: ${String(error)}`),
        createTimeoutError: () => new PdfAppearanceError('budget', 'PDF page processing timed out. Choose a smaller document or crop.'),
        createCrashError: (event) => new PdfAppearanceError('render', event.message || 'The PDF worker stopped unexpectedly.'),
        createMessageError: () => new PdfAppearanceError('render', 'The PDF worker returned unreadable page data.'),
        createPostError: (error) => new PdfAppearanceError('render', String(error)),
        onMessage: (response, { resolve, reject }) => {
          if (!response || response.id !== id || id !== sequence) return;
          if ('error' in response) {
            reject(new PdfAppearanceError(response.error.code, response.error.message));
            return;
          }
          if (!response.result || response.result.kind !== job.kind) {
            reject(new PdfAppearanceError('render', 'The PDF worker returned an unexpected result.'));
            return;
          }
          resolve(response.result);
        },
        post: (worker) => worker.postMessage({ id, source, job, password }),
      });
    },
  };
}
