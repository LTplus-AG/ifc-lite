/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Reply, Request } from './parse-worker.js';

/** The engine holds a whole file in memory. Above this many bytes the page does not offer it. */
export const MESHABLE = 50e6;

/** What this needs of a worker. */
export interface Port {
  postMessage(request: Request): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: { data: Reply }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
}

/** The engine in its worker. After a failure the worker is ended, and the next request starts a new one. */
export class EngineWorker {
  private worker: Port | undefined;
  private answer: (reply: Reply) => void = () => {};

  constructor(private readonly make: () => Port) {}

  ask(request: Request, answer: (reply: Reply) => void): void {
    this.answer = answer;
    this.worker ??= this.start();
    this.worker.postMessage(request);
  }

  private start(): Port {
    const worker = this.make();
    worker.addEventListener('message', ({ data }) => {
      if (this.worker !== worker) return;
      if (data.kind === 'failed') this.drop(worker);
      this.answer(data);
    });
    worker.addEventListener('error', ({ message }) => {
      if (this.worker !== worker) return;
      this.drop(worker);
      this.answer({ kind: 'failed', reason: message || 'the engine did not start. Loading this page again may help.' });
    });
    return worker;
  }

  private drop(worker: Port): void {
    worker.terminate();
    this.worker = undefined;
  }
}
