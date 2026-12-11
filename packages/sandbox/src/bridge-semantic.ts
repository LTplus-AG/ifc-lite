/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — `bim.semantic` namespace: `bim.semantic.evaluate`.
 *
 * Gated by the `semantic` permission (off by default in `DEFAULT_PERMISSIONS`),
 * and re-checked on every call against the real installed capability grants for
 * `semantic.evaluate` — mirroring `bridge-network.ts`.
 */

import type { Capability } from '@ifc-lite/extensions';
import type { NamespaceSchema } from './bridge-schema.js';
import type { SemanticRuleRunner } from './semantic-rules.js';

export function buildSemanticNamespace(
  grants: readonly Capability[],
  runner?: SemanticRuleRunner,
): NamespaceSchema {
  return {
    name: 'semantic',
    doc: 'Host-side bounded SPARQL and SHACL rule evaluation over extension-supplied RDF datasets. Requires the semantic.evaluate capability.',
    permission: 'semantic',
    methods: [
      {
        name: 'evaluate',
        doc: 'Load RDF inputs (Turtle or N-Triples) into a disposable metered private graph, run ordered SPARQL CONSTRUCT operations, validate compiled bounded SHACL shapes, and execute read-only SELECT queries.',
        args: ['dump'],
        paramNames: ['request'],
        tsParamTypes: ['BimSemantic.SemanticRuleRequest'],
        tsReturn: 'Promise<BimSemantic.SemanticRuleResult>',
        call: async (_sdk, args, context) => {
          const {
            SemanticDeniedError,
            hasSemanticEvaluateGrant,
            validateSemanticRuleRequest,
          } = await import('./semantic-rules.js');
          if (!hasSemanticEvaluateGrant(grants)) {
            throw new SemanticDeniedError(
              'bim.semantic.evaluate refused: extension does not hold the semantic.evaluate capability',
            );
          }
          if (!runner) {
            throw new Error('bim.semantic.evaluate: no semantic rule runner is configured on this host');
          }
          const request = validateSemanticRuleRequest(args[0]);
          return runner(request, context.hostSignal);
        },
        returns: 'value',
      },
    ],
  };
}
