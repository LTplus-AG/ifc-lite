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

function disposeSession(): void {
  void session?.then((evaluator) => evaluator.dispose(), () => { /* swallow-ok: a failed import has nothing to dispose */ });
  session = undefined;
}

// Teardown: a page restored from the back-forward cache starts a new evaluator.
globalThis.addEventListener?.('pagehide', disposeSession);

/** Options for the page's evaluator, such as a host's own worker transport. Replaces the current evaluator. */
export function configureIfcxParamEvaluator(options: EvaluatorOptions): void {
  disposeSession();
  evaluatorOptions = options;
}

function sessionEvaluator(): Promise<SessionEvaluator> {
  if (session) return session;
  const current: Promise<SessionEvaluator> = import('@ifc-lite/param-runtime').then(
    ({ createIfcxEvaluator }) => createIfcxEvaluator(evaluatorOptions),
    (error: unknown) => {
      // A failed chunk import is retried by the next evaluation.
      if (session === current) session = undefined;
      throw error;
    },
  );
  session = current;
  return current;
}

export interface IfcxParamEvaluationOptions {
  /** False once the load is no longer wanted (a newer load replaced it): stop evaluating and stay quiet. */
  isCurrent?: () => boolean;
}

/** Shown to the user: an evaluation was tried, or the file's definition is broken. A definition
 * the file does not embed (`unresolved`) is normal for baked-only files, so it is only logged. */
const NOTIFIED = new Set<ParamDiagnostic['status']>(['failed', 'pending', 'invalid']);

/** Run an IFCX parse with the page's evaluator, then report what it could not evaluate. */
export async function withIfcxParamEvaluation<T>(
  parse: (options: ParamOptions) => Promise<T>,
  { isCurrent = () => true }: IfcxParamEvaluationOptions = {},
): Promise<T> {
  const diagnostics: ParamDiagnostic[] = [];
  const evaluator: ParamOptions['evaluator'] = {
    // The chunk, worker and payload load on the first stale occurrence; a replaced load
    // keeps its stored geometry instead of holding the page's one worker.
    evaluate: async (request) => isCurrent()
      ? (await sessionEvaluator()).evaluate(request)
      : { status: 'pending', message: 'Evaluation was cancelled' },
  };
  const result = await parse({ evaluator, onParamDiagnostic: (d) => diagnostics.push(d) });
  if (!isCurrent()) return result;
  for (const { path, status, message, code } of diagnostics) {
    console.warn(`[ifcx-param] ${status} ${path}: ${message}${code ? ` (${code})` : ''}`);
  }
  const notified = diagnostics.filter(({ status }) => NOTIFIED.has(status));
  if (notified.length > 0) {
    const [first] = notified;
    const more = notified.length > 1 ? ` (+${notified.length - 1} more, see console)` : '';
    toast.info(`Parametric geometry kept its stored shape: ${first.message}${more}`);
  }
  return result;
}
