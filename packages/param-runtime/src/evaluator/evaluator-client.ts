/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createWorkerRpc, type RpcWorker } from '@ifc-lite/wasm-lifecycle';
import type { EvaluationFile } from '@ifc-lite/ifcx';
import type {
  EvaluatorWorkerInbound, EvaluatorWorkerOutbound, WorkerInput, WorkerResult,
} from './evaluator-protocol.js';

export interface EvaluatorClientOptions {
  /** Worker factory for hosts that supply their own worker transport. */
  createWorker?: () => RpcWorker;
  /** Deadline for the evaluation of one occurrence. Defaults to 30 seconds. */
  requestTimeoutMs?: number;
  /**
   * How long the evaluations of one file may take together, without the start of the worker. The
   * occurrence that runs into it and those after it are pending. Defaults to 120 seconds.
   */
  fileTimeoutMs?: number;
  /** Deadline for fetching and instantiating WASM. Defaults to 120 seconds. */
  startTimeoutMs?: number;
  /**
   * How long a failed start, or a definition that killed the worker, fails at once
   * before the next attempt. Defaults to 30 seconds.
   */
  retryAfterMs?: number;
}

/** The request never reached a worker: the worker failed to start or died first. */
export class EvaluatorUnavailableError extends Error {}

/** A deadline passed. The occurrence is neither evaluated nor wrong. */
export class EvaluatorTimeoutError extends Error {
  /** `file` when the deadline was what the file had left, so this occurrence need not be a slow one. */
  constructor(message: string, readonly file = false) {
    super(message);
  }
}

const positive = (ms: number) => ms > 0 ? ms : Infinity;

/** One parse of a file. Its deadline survives worker replacement. */
export class FileSession {
  private readonly timeoutMs: number;
  spentMs = 0;

  constructor(readonly id: number, readonly source: EvaluationFile, timeoutMs = 120_000) {
    this.timeoutMs = positive(timeoutMs);
  }

  remainingMs(): number {
    const left = this.timeoutMs - this.spentMs;
    if (left <= 0) throw this.stop();
    return left;
  }

  stop(): EvaluatorTimeoutError {
    // A timer can fire before Date.now() reflects the full elapsed interval.
    this.spentMs = this.timeoutMs;
    return new EvaluatorTimeoutError(`The evaluation of this file stopped after ${this.timeoutMs} ms`, true);
  }
}

function outbound(data: unknown): EvaluatorWorkerOutbound | undefined {
  return data !== null && typeof data === 'object' ? data as EvaluatorWorkerOutbound : undefined;
}

export function createEvaluatorClient(options: EvaluatorClientOptions) {
  const worker = options.createWorker?.()
    ?? new Worker(new URL('./evaluator.worker.ts', import.meta.url), { type: 'module' });
  const rpc = createWorkerRpc({
    worker,
    label: 'IFCX evaluator worker',
    onRequestTimeout: 'kill',
    decode: data => {
      const message = outbound(data);
      if (message?.type === 'result') return { id: message.id, value: message.result };
      if (message?.type === 'error') return { id: message.id, error: new Error(message.message) };
      return undefined;
    },
  });
  const ready = rpc.start({
    post: () => rpc.notify({ type: 'init' } satisfies EvaluatorWorkerInbound),
    accept: data => {
      const message = outbound(data);
      if (message?.type === 'ready') return { ready: undefined };
      if (message?.type === 'init-error') return { error: new Error(message.message) };
      return undefined;
    },
    timeoutMs: options.startTimeoutMs ?? 120_000,
  });

  const requestTimeoutMs = positive(options.requestTimeoutMs ?? 30_000);
  // The files this worker was asked about, and whether it has answered with a result and so holds the file.
  const opened = new Map<number, boolean>();
  let started = false;
  void ready.then(() => { started = true; }, () => { /* swallow-ok: evaluate reports the start failure */ });
  // One request at a time, so a queued request's deadline starts when the worker can take it,
  // and a worker death is attributable to the single request in flight.
  let queue: Promise<unknown> = ready;
  let inFlight: WorkerInput | undefined;
  let killedBy: WorkerInput | undefined;
  let diedAt: number | undefined;
  rpc.onDeath(() => {
    killedBy = inFlight;
    diedAt = Date.now();
  });
  return {
    get started(): boolean {
      return started;
    },
    /** When the worker died, or undefined while it lives. */
    get diedAt(): number | undefined {
      return diedAt;
    },
    /** The request that was running when the worker died, if any. */
    get killedBy(): WorkerInput | undefined {
      return killedBy;
    },
    evaluate(input: WorkerInput, file: FileSession): Promise<WorkerResult> {
      const run = async () => {
        // A preceding request in this queue may have exhausted the file.
        const left = file.remainingMs();
        if (!rpc.alive) {
          const state = started ? 'stopped before this request ran' : 'failed to start';
          throw new EvaluatorUnavailableError(`IFCX evaluator worker ${state}: ${rpc.deadReason?.message}`);
        }
        // Sent again after an error reply. A worker that holds the file ignores it.
        const open = opened.get(file.id) ? undefined : file.source;
        if (open) opened.set(file.id, false);
        const start = Date.now();
        inFlight = input;
        try {
          const result = await rpc.request<WorkerResult>(
            id => ({ type: 'evaluate', id, file: file.id, open, input } satisfies EvaluatorWorkerInbound),
            {
              timeoutMs: Math.min(requestTimeoutMs, left),
              timeoutError: () => left <= requestTimeoutMs ? file.stop()
                : new EvaluatorTimeoutError(`The evaluation did not finish within ${requestTimeoutMs} ms`),
            },
          );
          opened.set(file.id, true);
          return result;
        } finally {
          inFlight = undefined;
          file.spentMs += Math.max(0, Date.now() - start);
        }
      };
      const result = queue.then(run, run);
      queue = result.catch(() => { /* swallow-ok: the caller observes the rejection through result */ });
      return result;
    },
    release(file: number): void {
      if (opened.delete(file)) rpc.notify({ type: 'release', file } satisfies EvaluatorWorkerInbound);
    },
    dispose(): void {
      rpc.dispose(new Error('IFCX evaluator is disposed'));
    },
  };
}
