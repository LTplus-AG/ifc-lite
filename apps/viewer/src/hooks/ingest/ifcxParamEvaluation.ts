/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parametric IFCX evaluation for every IFCX parse the viewer runs (#13035).
 * One evaluator per page: its chunk, its module worker and the `@ifc-lite/wasm/ifcx-param`
 * payload load on the first stale occurrence, so a file whose bakes match its inputs
 * loads none of them. A chunk that fails to load is a diagnostic for that occurrence. Diagnostics go to the console and one toast per parse;
 * the parser keeps the stored geometry for any occurrence it could not re-evaluate.
 */

import type { IfcxParseOptions, ParamDiagnostic } from '@ifc-lite/ifcx';
import { toast } from '../../components/ui/toast.js';

type ParamOptions = Required<Pick<IfcxParseOptions, 'evaluator' | 'onParamDiagnostic'>>;
type SessionEvaluator = ParamOptions['evaluator'] & { dispose(): void };
type EvaluatorOptions = Parameters<typeof import('@ifc-lite/param-runtime').createIfcxEvaluator>[0];

let session: Promise<SessionEvaluator> | undefined;
let evaluatorOptions: EvaluatorOptions;

/** Options for the page's evaluator, such as a host's own worker transport. Replaces the current evaluator. */
export function configureIfcxParamEvaluator(options: EvaluatorOptions): void {
  void session?.then((evaluator) => evaluator.dispose(), () => { /* swallow-ok: a failed start has nothing to dispose */ });
  session = undefined;
  evaluatorOptions = options;
}

function sessionEvaluator(): Promise<SessionEvaluator> {
  if (session) return session;
  const current: Promise<SessionEvaluator> = import('@ifc-lite/param-runtime').then(({ createIfcxEvaluator }) => {
    const evaluator = createIfcxEvaluator(evaluatorOptions);
    // Teardown: a page restored from the back-forward cache starts a new evaluator.
    globalThis.addEventListener?.('pagehide', () => {
      evaluator.dispose();
      if (session === current) session = undefined;
    }, { once: true });
    return evaluator;
  }, (error: unknown) => {
    // A failed chunk load is retried by the next parse.
    if (session === current) session = undefined;
    throw error;
  });
  session = current;
  return current;
}

const lazyEvaluator: ParamOptions['evaluator'] = {
  evaluate: async (request) => (await sessionEvaluator()).evaluate(request),
};

/** Run an IFCX parse with the page's evaluator, then report what it could not evaluate. */
export async function withIfcxParamEvaluation<T>(parse: (options: ParamOptions) => Promise<T>): Promise<T> {
  const diagnostics: ParamDiagnostic[] = [];
  const result = await parse({ evaluator: lazyEvaluator, onParamDiagnostic: (d) => diagnostics.push(d) });
  if (diagnostics.length > 0) {
    for (const { path, status, message, code } of diagnostics) {
      console.warn(`[ifcx-param] ${status} ${path}: ${message}${code ? ` (${code})` : ''}`);
    }
    const [first] = diagnostics;
    const more = diagnostics.length > 1 ? ` (+${diagnostics.length - 1} more, see console)` : '';
    toast.info(`Parametric geometry kept its stored shape: ${first.message}${more}`);
  }
  return result;
}
