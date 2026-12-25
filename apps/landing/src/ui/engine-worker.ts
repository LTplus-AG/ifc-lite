/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { news } from '../world/again.js';
import type { Answer, Reply, Request } from './parse-worker.js';
import { Patience, type Page } from './patience.js';

/** The engine holds a whole file in memory. Above this many bytes the page does not offer it. */
export const MESHABLE = 50e6;
/** Without any word from the worker for this long it is taken for stuck, whatever the file. Time in a hidden tab does not count. */
export const SILENCE = 60_000;

/** What this needs of a worker. */
export interface Port {
  postMessage(request: Request): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: { data: Reply }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
}

/** The engine in its worker. After a failure, or a minute without a word, the worker is ended, and the next request starts a new one. */
export class EngineWorker {
  private worker: Port | undefined;
  private answer: (reply: Answer) => void = () => {};
  private patience: Patience | undefined;

  constructor(private readonly make: () => Port, private readonly page?: Page) {}

  ask(request: Request, answer: (reply: Answer) => void): void {
    this.answer = answer;
    const worker = (this.worker ??= this.start());
    this.patience?.end();
    this.patience = new Patience(SILENCE, () => 0, () => {
      this.drop(worker);
      this.answer({ kind: 'failed', reason: 'the engine has said nothing for a minute. You can try again.' });
    }, this.page);
    worker.postMessage(request);
  }

  private start(): Port {
    const worker = this.make();
    worker.addEventListener('message', ({ data }) => {
      if (this.worker !== worker) return;
      if (data.kind === 'failed') this.drop(worker);
      else if (data.kind === 'done') this.patience?.end();
      else {
        this.patience?.renew();
        // While its download fills a slow line, the files of the page wait their turn.
        news();
      }
      if (data.kind !== 'alive') this.answer(data);
    });
    worker.addEventListener('error', ({ message }) => {
      if (this.worker !== worker) return;
      this.drop(worker);
      this.answer({ kind: 'failed', reason: message || 'the engine did not start. Loading this page again may help.' });
    });
    return worker;
  }

  private drop(worker: Port): void {
    this.patience?.end();
    worker.terminate();
    this.worker = undefined;
  }
}
