/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Evaluator } from '@ifc-lite/ifcx';
import {
  createEvaluatorClient, EvaluatorUnavailableError, type EvaluatorClientOptions,
} from './evaluator/evaluator-client.js';
import type { WorkerInput, WorkerResult } from './evaluator/evaluator-protocol.js';

/** Create an evaluator whose module worker starts when evaluation is first requested. */
export function createIfcxEvaluator(options: EvaluatorClientOptions = {}): Evaluator & { dispose(): void } {
  let client: ReturnType<typeof createEvaluatorClient> | undefined;
  let disposed = false;
  const retryAfterMs = options.retryAfterMs ?? 30_000;
  const cooling = (since: number) => Date.now() - since < retryAfterMs;
  // A definition that killed a worker fails at once for a while, so one load does not pay
  // a deadline and a worker start for each of its occurrences. Later loads retry it.
  const killers = new Map<string, { error: unknown; at: number }>();

  async function attempt(input: WorkerInput, retry: boolean): Promise<WorkerResult> {
    // A dead worker is replaced, except a failed start while it is cooling down.
    const diedAt = client?.diedAt;
    if (!client || (diedAt !== undefined && (client.started || !cooling(diedAt)))) {
      client = createEvaluatorClient(options);
    }
    const current = client;
    try {
      return await current.evaluate(input);
    } catch (error) {
      if (current.killedBy === input) killers.set(input.definitionDigest, { error, at: Date.now() });
      // Queued behind the request that killed the worker: it never ran, so try a fresh one.
      else if (retry && current.started && error instanceof EvaluatorUnavailableError
        && !killers.has(input.definitionDigest)) return attempt(input, false);
      throw error;
    }
  }

  return {
    async evaluate({ definitionJson, definitionDigest, valuesJson, profile }) {
      if (disposed) throw new Error('IFCX evaluator is disposed');
      const killer = killers.get(definitionDigest);
      if (killer && cooling(killer.at)) throw killer.error;
      killers.delete(definitionDigest);
      return attempt({ definitionJson, definitionDigest, valuesJson, profile }, true);
    },
    dispose() {
      disposed = true;
      client?.dispose();
    },
  };
}
