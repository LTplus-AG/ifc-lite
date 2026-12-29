/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One worker that answers for a changing input. One request runs at a time and only the newest waits behind it, so
 * fast typing cannot queue work. A request that a newer one replaced resolves to `null`, never to a result for an
 * input that is no longer shown.
 */

export interface LatestWorkerLike<Request, Response> {
  onmessage: ((event: MessageEvent<Response>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: Request): void;
  terminate(): void;
}

/** How a worker says that a request failed. */
export interface WorkerFailure { id: number; error: string }

export interface LatestWorker<Input, Result> {
  /** `null` when a newer request replaced this one, or on dispose. Rejects when it could not run. */
  run(input: Input): Promise<Result | null>;
  dispose(): void;
}

export interface LatestWorkerOptions<Input, Result, Request, Answer> {
  create: () => LatestWorkerLike<Request, Answer | WorkerFailure>;
  timeoutMs: number;
  /** `fresh`: the first request a worker gets, which has no state from an earlier one. */
  request(input: Input, id: number, fresh: boolean): Request;
  result(answer: Answer): Result;
  /** What the job is called in an error: "The definition check". */
  name: string;
}

export function createLatestWorker<Input, Result, Request, Answer extends { id: number }>(
  { create, timeoutMs, request, result, name }: LatestWorkerOptions<Input, Result, Request, Answer>,
): LatestWorker<Input, Result> {
  interface Job { id: number; input: Input; resolve(result: Result | null): void; reject(error: Error): void }
  const isFailure = (data: Answer | WorkerFailure): data is WorkerFailure => 'error' in data;
  let worker: LatestWorkerLike<Request, Answer | WorkerFailure> | undefined;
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

  /** The worker is gone or cannot be trusted; the next request gets a new one. */
  function fail(message: string): void {
    stopWorker();
    settle((job) => job.reject(new Error(message)));
  }

  function spawn(): LatestWorkerLike<Request, Answer | WorkerFailure> {
    const created = create();
    created.onmessage = ({ data }) => {
      if (data.id !== running?.id) return;
      // A trap can leave the wasm instance broken, so an error ends this worker too.
      if (isFailure(data)) fail(data.error);
      else settle((job) => job.resolve(result(data)));
    };
    created.onerror = (event) => fail(event.message || `${name} stopped`);
    created.onmessageerror = () => fail(`${name} sent an unreadable result`);
    return created;
  }

  function start(job: Job): void {
    running = job;
    timer = setTimeout(() => fail(`${name} took too long`), timeoutMs);
    try {
      const fresh = !worker;
      worker ??= spawn();
      worker.postMessage(request(job.input, job.id, fresh));
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    run(input) {
      return new Promise((resolve, reject) => {
        lastId += 1;
        const job: Job = { id: lastId, input, resolve, reject };
        if (!running) return start(job);
        waiting?.resolve(null);
        waiting = job;
        // The running input is already old: its answer ends the job but says nothing.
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
