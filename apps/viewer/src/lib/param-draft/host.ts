/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the writer of `@ifc-lite/ifcx` evaluates a draft with in the page: the page's evaluator, and a worker for the values. */

import type { EvaluationFile, EvaluationRequest, Evaluator, ParamFailure, ParamWriterHost } from '@ifc-lite/ifcx';
import { createLatestWorker, type LatestWorkerLike } from '../workers/latest-worker.js';
import type { HostWorkerRequest, HostWorkerResponse, ValuesQuestion } from './host-protocol.js';

/** Includes the first download of the wasm. */
const TIMEOUT_MS = 60_000;
const ENDED: ParamFailure = { status: 'pending', message: 'The evaluation was ended' };
type Answered = Exclude<HostWorkerResponse, { error: string }>;

const createWorker = (): LatestWorkerLike<HostWorkerRequest, HostWorkerResponse> =>
  new Worker(new URL('./host.worker.ts', import.meta.url), { type: 'module' });

export type DraftHost = ParamWriterHost & { dispose(): void };

/** The writer asks one question at a time, so none is replaced by a newer one. */
export function createDraftHost(page: Required<Evaluator>, create = createWorker): DraftHost {
  let evaluatorId = 'ifcx-param';
  const worker = createLatestWorker<ValuesQuestion, Answered, HostWorkerRequest, Answered>({
    create, timeoutMs: TIMEOUT_MS, name: 'The evaluation of the values',
    request: (question, id) => ({ id, ...question }),
    result: (answered) => answered,
  });
  let disposed = false;
  let end!: () => void;
  const ended = new Promise<ParamFailure>(resolve => { end = () => resolve(ENDED); });

  // Cancellation stops the writer waiting, but a queued page request may not
  // have opened its file yet. Count the real requests, including late failures.
  const files = new WeakMap<EvaluationFile, { pending: number; released: boolean }>();
  async function evaluate(request: EvaluationRequest) {
    const { file } = request;
    let use = files.get(file);
    if (!use) {
      use = { pending: 0, released: false };
      files.set(file, use);
    }
    if (use.released) return ENDED;
    use.pending++;
    try {
      return await page.evaluate(request);
    } finally {
      use.pending--;
      if (use.released && !use.pending) page.release(file);
    }
  }

  async function ask(question: ValuesQuestion) {
    if (disposed) return null;
    const answered = await worker.run(question);
    if (disposed || !answered) return null;
    if (answered.ask !== question.ask) throw new Error('Unexpected draft worker answer');
    evaluatorId = answered.evaluator;
    return answered;
  }
  return {
    // The page worker also serves other models. Release only this writer's file.
    evaluator: {
      evaluate: request => disposed ? ended : Promise.race([evaluate(request), ended]),
      release(file) {
        const use = files.get(file);
        if (!use || use.released) return;
        use.released = true;
        if (!use.pending) page.release(file);
      },
    },
    get id() { return evaluatorId; },
    async values(request) {
      const result = await ask({ ask: 'values', request });
      return result?.ask === 'values' ? result.answer : ENDED;
    },
    async canonical(definition, file) {
      const result = await ask({ ask: 'canonical', definition, file });
      return result?.ask === 'canonical' ? result.answer : ENDED;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      end();
      worker.dispose();
    },
  };
}
