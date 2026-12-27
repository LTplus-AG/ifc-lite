/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EvaluationFile, Evaluator } from '@ifc-lite/ifcx';
import {
  createEvaluatorClient, EvaluatorTimeoutError, EvaluatorUnavailableError, FileSession, type EvaluatorClientOptions,
} from './evaluator/evaluator-client.js';
import type { WorkerInput, WorkerResult } from './evaluator/evaluator-protocol.js';

/** Create an evaluator whose module worker starts when evaluation is first requested. */
export function createIfcxEvaluator(options: EvaluatorClientOptions = {}): Required<Evaluator> & { dispose(): void } {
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

  const sessions = new WeakMap<EvaluationFile, FileSession>();
  let nextFile = 1;
  function sessionOf(source: EvaluationFile): FileSession {
    let session = sessions.get(source);
    if (!session) sessions.set(source, session = new FileSession(nextFile++, source, options.fileTimeoutMs));
    return session;
  }

  // A new worker gets the documents again and starts the crate's own per-file limits anew. The time
  // spent on the file counts on.
  async function attempt(input: WorkerInput, file: FileSession, retry: boolean): Promise<WorkerResult> {
    // Also checked on retry, so a request queued at dispose() starts no new worker.
    if (disposed) throw new Error('IFCX evaluator is disposed');
    file.remainingMs();
    const previous = killers.get(input.definitionDigest);
    if (previous && cooling(previous.at)) throw previous.error;
    killers.delete(input.definitionDigest);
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
      return await current.evaluate(input, file);
    } catch (error) {
      if (error instanceof EvaluatorTimeoutError && error.file) throw error;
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
      if (retry) return attempt(input, file, false);
      throw error;
    }
  }

  return {
    async evaluate({ file, definitionDigest, nodesJson, profile, occurrence }) {
      if (disposed) throw new Error('IFCX evaluator is disposed');
      try {
        return await attempt({ definitionDigest, path: occurrence.node.path, nodesJson, profile }, sessionOf(file), true);
      } catch (error) {
        if (error instanceof EvaluatorTimeoutError) return { status: 'pending', message: error.message };
        throw error;
      }
    },
    release(file) {
      const session = sessions.get(file);
      if (session) client?.release(session.id);
    },
    dispose() {
      disposed = true;
      client?.dispose();
    },
  };
}
