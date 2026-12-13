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
  // A worker constructor that throws (a bad or cross-origin script URL, no module
  // worker support) cools down too.
  let constructFailure: { error: unknown; at: number } | undefined;

  async function attempt(input: WorkerInput, retry: boolean): Promise<WorkerResult> {
    // Also checked on retry, so a request queued at dispose() starts no new worker.
    if (disposed) throw new Error('IFCX evaluator is disposed');
    // A dead worker is replaced, except a failed start while it is cooling down.
    const diedAt = client?.diedAt;
    if (!client || (diedAt !== undefined && (client.started || !cooling(diedAt)))) {
      if (constructFailure && cooling(constructFailure.at)) throw constructFailure.error;
      try {
        client = createEvaluatorClient(options);
        constructFailure = undefined;
      } catch (error) {
        constructFailure = { error, at: Date.now() };
        throw error;
      }
    }
    const current = client;
    try {
      return await current.evaluate(input);
    } catch (error) {
      if (current.killedBy === input) {
        for (const [digest, { at }] of killers) if (!cooling(at)) killers.delete(digest);
        killers.set(input.definitionDigest, { error, at: Date.now() });
        throw error;
      }
      if (!(error instanceof EvaluatorUnavailableError) || !current.started) throw error;
      // Queued behind the request that killed the worker: same definition, same cause.
      const killer = killers.get(input.definitionDigest);
      if (killer) throw killer.error;
      // Otherwise it never ran, so try once on a fresh worker.
      if (retry) return attempt(input, false);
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
