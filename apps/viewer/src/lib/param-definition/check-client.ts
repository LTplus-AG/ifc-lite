/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The editor's side of the check worker. One check runs at a time and only the
 * newest text waits behind it, so fast typing on a large document cannot queue
 * work. A request that a newer one replaced resolves to `null`, never to a
 * result for text the editor no longer shows.
 */

import type { DefinitionCheck } from './check.js';
import type { DefinitionWorkerRequest, DefinitionWorkerResponse } from './definition-check-protocol.js';

export interface DefinitionWorkerLike {
  onmessage: ((event: MessageEvent<DefinitionWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: DefinitionWorkerRequest): void;
  terminate(): void;
}

export interface DefinitionChecker {
  /** `null` when a newer request replaced this one, or the checker was disposed. Rejects when the check could not run. */
  check(text: string, documents: readonly string[]): Promise<DefinitionCheck | null>;
  dispose(): void;
}

/** Includes the first download of the wasm. The evaluator's own watchdogs end normal work well before. */
const TIMEOUT_MS = 60_000;

const createWorker = (): DefinitionWorkerLike =>
  new Worker(new URL('./definition-check.worker.ts', import.meta.url), { type: 'module' });

interface Job extends DefinitionWorkerRequest {
  resolve(check: DefinitionCheck | null): void;
  reject(error: Error): void;
}

export function createDefinitionChecker(
  { create = createWorker, timeoutMs = TIMEOUT_MS }: { create?: () => DefinitionWorkerLike; timeoutMs?: number } = {},
): DefinitionChecker {
  let worker: DefinitionWorkerLike | undefined;
  let running: Job | undefined;
  let waiting: Job | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;

  function stopWorker(): void {
    worker?.terminate();
    worker = undefined;
  }

  /** Ends the running job and starts the one waiting behind it. */
  function settle(outcome: (job: Job) => void): void {
    const job = running;
    if (!job) return;
    clearTimeout(timer);
    running = undefined;
    outcome(job);
    const next = waiting;
    waiting = undefined;
    if (next) start(next);
  }

  /** The worker is gone or cannot be trusted; the next check gets a new one. */
  function fail(message: string): void {
    stopWorker();
    settle((job) => job.reject(new Error(message)));
  }

  function spawn(): DefinitionWorkerLike {
    const created = create();
    created.onmessage = ({ data }) => {
      if (data.id !== running?.id) return;
      // A trap can leave the wasm instance broken, so an error ends this worker too.
      if ('error' in data) fail(data.error);
      else settle((job) => job.resolve(data.check));
    };
    created.onerror = (event) => fail(event.message || 'The definition check stopped');
    created.onmessageerror = () => fail('The definition check sent an unreadable result');
    return created;
  }

  function start(job: Job): void {
    running = job;
    timer = setTimeout(() => fail('The definition check took too long'), timeoutMs);
    try {
      worker ??= spawn();
      worker.postMessage({ id: job.id, text: job.text, documents: job.documents });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    check(text, documents) {
      return new Promise((resolve, reject) => {
        lastId += 1;
        const job: Job = { id: lastId, text, documents, resolve, reject };
        if (!running) return start(job);
        waiting?.resolve(null);
        waiting = job;
        // The running text is already old: its answer ends the job but says nothing.
        running.resolve(null);
      });
    },
    dispose() {
      clearTimeout(timer);
      stopWorker();
      running?.resolve(null);
      waiting?.resolve(null);
      running = waiting = undefined;
    },
  };
}
