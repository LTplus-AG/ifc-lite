/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread client for disposable semantic-rule Web Workers.
 *
 * Spawns one isolated worker per `bim.semantic.evaluate` call, wires the
 * sandbox's `AbortSignal` directly to `worker.terminate()`, and guarantees
 * cleanup on completion, error, or timeout.
 */

import type {
  SemanticRuleRequest,
  SemanticRuleResult,
  SemanticRuleRunner,
} from '@ifc-lite/sandbox';
import type {
  SemanticRulesWorkerRequest,
  SemanticRulesWorkerResponse,
} from '../../workers/semanticRules.worker.js';

export interface SemanticWorkerLike {
  onmessage: ((event: MessageEvent<SemanticRulesWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: SemanticRulesWorkerRequest): void;
  terminate(): void;
}

export interface SemanticWorkerClientOptions {
  workerFactory?: () => SemanticWorkerLike;
}

let nextJobId = 1;

function defaultWorkerFactory(): SemanticWorkerLike {
  return new Worker(
    new URL('../../workers/semanticRules.worker.ts', import.meta.url),
    { type: 'module' },
  );
}

/**
 * Create a `SemanticRuleRunner` backed by a disposable Web Worker per call.
 * Terminates the worker immediately when `signal` aborts or the job settles.
 */
export function createSemanticWorkerRunner(
  options: SemanticWorkerClientOptions = {},
): SemanticRuleRunner {
  const factory = options.workerFactory ?? defaultWorkerFactory;

  return (request: SemanticRuleRequest, signal?: AbortSignal): Promise<SemanticRuleResult> => {
    if (signal?.aborted) {
      return Promise.reject(new Error('semantic rule evaluation cancelled'));
    }
    const id = nextJobId++;
    return new Promise<SemanticRuleResult>((resolve, reject) => {
      let worker: SemanticWorkerLike;
      try {
        worker = factory();
      } catch (err) {
        reject(new Error(`Cannot start semantic rules worker: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      let settled = false;
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
      };
      const finish = (err?: Error, result?: SemanticRuleResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(result!);
      };
      const onAbort = () => finish(new Error('semantic rule evaluation cancelled'));

      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }

      worker.onmessage = (event) => {
        const response = event.data;
        if (!response || response.id !== id) return;
        if ('error' in response) {
          finish(new Error(response.error));
          return;
        }
        finish(undefined, response.result);
      };
      worker.onerror = (event) => {
        finish(new Error(event.message || 'The semantic rules worker stopped unexpectedly.'));
      };
      worker.onmessageerror = () => {
        finish(new Error('The semantic rules worker returned unreadable data.'));
      };

      try {
        worker.postMessage({ id, request });
      } catch (err) {
        finish(new Error(`Failed to post semantic rules job: ${err instanceof Error ? err.message : String(err)}`));
      }
    });
  };
}

/**
 * Default host runner: uses a disposable Web Worker whenever `Worker` exists
 * (browser / viewer), and falls back to lazy `@ifc-lite/semantic` evaluation
 * in worker-less Node test environments.
 */
export const defaultSemanticRuleRunner: SemanticRuleRunner = async (request, signal) => {
  if (typeof Worker !== 'undefined') {
    return createSemanticWorkerRunner()(request, signal);
  }
  const { evaluateSemanticRules } = await import('@ifc-lite/semantic');
  return evaluateSemanticRules(request, { signal });
};
