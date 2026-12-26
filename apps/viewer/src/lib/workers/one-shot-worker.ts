/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared promise/abort/timeout/teardown lifecycle for one-shot Web Worker runs
 * (one worker spawned per request, terminated the moment the run settles or is
 * aborted). Each caller keeps its own `new Worker(new URL(..., import.meta.url))`
 * so Vite continues to bundle every worker statically.
 */

import { resolve as translate } from '@/i18n/registry';
import { isMissingWorkerScript, recoverMissingFile } from '@/lib/missing-file';

export interface OneShotWorkerLike<TResponse> {
  onmessage: ((event: MessageEvent<TResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  terminate(): void;
}

export interface OneShotWorkerCallbacks<TResult> {
  resolve: (value: TResult) => void;
  reject: (error: unknown) => void;
  resetTimeout: () => void;
}

export interface OneShotWorkerOptions<
  TWorker extends OneShotWorkerLike<TResponse>,
  TResponse,
  TResult,
> {
  createWorker: () => TWorker;
  /** The caller does the job another way when the worker fails, so a missing worker script needs no notice to the user. */
  hasFallback?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  registerCancel?: (cancel: () => void) => void;
  onSettle?: () => void;
  createAbortError?: () => unknown;
  createStartError: (error: unknown) => unknown;
  createTimeoutError?: () => unknown;
  /** `message` is empty for a crash the browser does not explain, and names a missing worker script (#14702). */
  createCrashError: (crash: { message: string }) => unknown;
  createMessageError?: () => unknown;
  createPostError?: (error: unknown) => unknown;
  onMessage: (message: TResponse, controls: OneShotWorkerCallbacks<TResult>) => void;
  post: (worker: TWorker) => void;
}

export function oneShotWorkerRun<
  TWorker extends OneShotWorkerLike<TResponse>,
  TResponse,
  TResult,
>(options: OneShotWorkerOptions<TWorker, TResponse, TResult>): Promise<TResult> {
  const makeAbort = options.createAbortError ?? (() => new DOMException('Worker request cancelled', 'AbortError'));
  const makePostError = options.createPostError ?? ((error: unknown) => (error instanceof Error ? error : new Error(String(error))));

  return new Promise<TResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(makeAbort());
      return;
    }

    let worker: TWorker;
    try {
      worker = options.createWorker();
    } catch (error) {
      reject(options.createStartError(error));
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      if (options.createMessageError) worker.onmessageerror = null;
      worker.terminate();
      options.onSettle?.();
      fn();
    };

    const onAbort = () => settle(() => reject(makeAbort()));
    const armTimer = (): void => {
      if (settled || options.timeoutMs === undefined || !options.createTimeoutError) return;
      if (timer !== null) clearTimeout(timer);
      const createTimeoutError = options.createTimeoutError;
      timer = setTimeout(() => settle(() => reject(createTimeoutError())), options.timeoutMs);
    };

    options.registerCancel?.(onAbort);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    armTimer();

    const controls: OneShotWorkerCallbacks<TResult> = {
      resolve: (value) => settle(() => resolve(value)),
      reject: (error) => settle(() => reject(error)),
      resetTimeout: armTimer,
    };

    worker.onmessage = (event) => {
      if (settled) return;
      try {
        options.onMessage(event.data, controls);
      } catch (error) {
        settle(() => reject(error instanceof Error ? error : new Error(String(error))));
      }
    };
    worker.onerror = (event) => settle(() => {
      // The caller shows the text.
      const missing = isMissingWorkerScript(event);
      if (missing && !options.hasFallback) void recoverMissingFile({ shownByCaller: true });
      reject(options.createCrashError({ message: missing ? translate('viewerShell.missingFile.message') : event.message }));
    });
    if (options.createMessageError) {
      const createMessageError = options.createMessageError;
      worker.onmessageerror = () => settle(() => reject(createMessageError()));
    }

    if (options.signal?.aborted) {
      onAbort();
      return;
    }

    try {
      options.post(worker);
    } catch (error) {
      settle(() => reject(makePostError(error)));
    }

    if (options.signal?.aborted) onAbort();
  });
}
