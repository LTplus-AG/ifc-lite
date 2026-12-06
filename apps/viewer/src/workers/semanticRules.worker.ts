/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Disposable Web Worker for host-side bounded SPARQL and SHACL rule evaluation.
 *
 * Each `bim.semantic.evaluate()` call spawns a fresh worker so linear WebAssembly
 * memory is reclaimed when the job ends, and deadline cancellation terminates the
 * worker immediately without poisoning future invocations.
 */

import { evaluateSemanticRules } from '@ifc-lite/semantic/rules';
import type { SemanticRuleRequest, SemanticRuleResult } from '@ifc-lite/sandbox';

export interface SemanticRulesWorkerRequest {
  id: number;
  request: SemanticRuleRequest;
}

export type SemanticRulesWorkerResponse =
  | { id: number; result: SemanticRuleResult }
  | { id: number; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<SemanticRulesWorkerRequest>) => void) | null;
  postMessage(message: SemanticRulesWorkerResponse): void;
}

const scope: WorkerScope = self;

scope.onmessage = (event: MessageEvent<SemanticRulesWorkerRequest>) => {
  const payload = event.data;
  if (!payload) return;
  void evaluateSemanticRules(payload.request).then(
    (result) => {
      scope.postMessage({ id: payload.id, result });
    },
    (err: unknown) => {
      scope.postMessage({
        id: payload.id,
        error: err instanceof Error ? err.message : String(err),
      });
    },
  );
};
