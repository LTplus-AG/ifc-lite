/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Evaluator } from '@ifc-lite/ifcx';
import { createEvaluatorClient, type EvaluatorClientOptions } from './evaluator/evaluator-client.js';

/** Create an evaluator whose module worker starts when evaluation is first requested. */
export function createIfcxEvaluator(options: EvaluatorClientOptions = {}): Evaluator & { dispose(): void } {
  let client: ReturnType<typeof createEvaluatorClient> | undefined;
  let disposed = false;
  // A definition whose evaluation killed a worker fails at once afterwards instead of
  // costing every later occurrence another deadline and worker start.
  const killers = new Map<string, unknown>();
  return {
    async evaluate({ definitionJson, definitionDigest, valuesJson, profile }) {
      if (disposed) throw new Error('IFCX evaluator is disposed');
      if (killers.has(definitionDigest)) throw killers.get(definitionDigest);
      // A worker that died after starting is replaced; a failed start stays failed.
      if (!client || client.replaceable) client = createEvaluatorClient(options);
      const current = client;
      const input = { definitionJson, definitionDigest, valuesJson, profile };
      try {
        return await current.evaluate(input);
      } catch (error) {
        if (current.killedBy === input) killers.set(definitionDigest, error);
        throw error;
      }
    },
    dispose() {
      disposed = true;
      client?.dispose();
    },
  };
}
