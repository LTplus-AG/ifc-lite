/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Evaluator } from '@ifc-lite/ifcx';
import { createEvaluatorClient, type EvaluatorClientOptions } from './evaluator/evaluator-client.js';

/** Create an evaluator whose module worker starts when evaluation is first requested. */
export function createIfcxEvaluator(options: EvaluatorClientOptions = {}): Evaluator & { dispose(): void } {
  let client: ReturnType<typeof createEvaluatorClient> | undefined;
  let disposed = false;
  return {
    async evaluate({ definitionJson, definitionDigest, valuesJson, profile }) {
      if (disposed) throw new Error('IFCX evaluator is disposed');
      // A dead worker (timeout, crash, failed start) is replaced for the next request.
      if (!client?.alive) client = createEvaluatorClient(options);
      return client.evaluate({ definitionJson, definitionDigest, valuesJson, profile });
    },
    dispose() {
      disposed = true;
      client?.dispose();
    },
  };
}
