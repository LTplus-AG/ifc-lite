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

import { resolve as translate } from '@/i18n/registry';
import type { Evaluator, IfcxParseOptions, ParamDiagnostic } from '@ifc-lite/ifcx';
import { toast } from '../../components/ui/toast.js';

export type ParamOptions = Required<Pick<IfcxParseOptions, 'evaluator' | 'onParamDiagnostic' | 'retainParametric'>>;
type SessionEvaluator = Required<ParamOptions['evaluator']> & { dispose(): void };
type EvaluatorOptions = Parameters<typeof import('@ifc-lite/param-runtime').createIfcxEvaluator>[0];

let session: Promise<SessionEvaluator> | undefined;
let evaluatorOptions: EvaluatorOptions;

function disposeSession(): void {
  void session?.then((evaluator) => evaluator.dispose(), () => { /* swallow-ok: a failed import has nothing to dispose */ });
  session = undefined;
}

// Teardown when the page is discarded. A page kept in the back-forward cache keeps its
// evaluator, so a parse frozen mid-evaluation can finish after the page is restored.
globalThis.addEventListener?.('pagehide', (event) => {
  if (!(event as PageTransitionEvent).persisted) disposeSession();
});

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

/** The page's evaluator, whose chunk, worker and payload load with the first request. */
export const ifcxParamEvaluator: Required<Evaluator> = {
  evaluate: async (request) => (await sessionEvaluator()).evaluate(request),
  release: (file) => {
    void session?.then((evaluator) => evaluator.release(file), () => { /* swallow-ok: a failed import holds no file */ });
  },
};

export interface IfcxParamEvaluationOptions {
  /** False once the load is no longer wanted (a newer load replaced it): stop evaluating and stay quiet. */
  isCurrent?: () => boolean;
}

/** Shown to the user: an evaluation was tried, the inputs changed and could not be evaluated (`stale`),
 * the file's definition is broken, or a bake could not be checked or differs from its evaluation.
 * A definition the file does not embed (`unresolved`) is normal for baked-only files, so
 * without a code it is only logged. */
const NOTIFIED = new Set<ParamDiagnostic['status']>(['failed', 'pending', 'stale', 'invalid']);
/** A bake that matches its stamps and was not evaluated: the normal state of a current file. */
const isMatching = ({ status, code }: ParamDiagnostic) => status === 'unverified' && code === undefined;
/** What concerns the stored ports only is logged: the viewer shows nothing that uses them. */
function isNotified({ status, code, pointer }: ParamDiagnostic): boolean {
  if (code === 'portShape' || code === 'portDigest') return false;
  if (status === 'unverified' && code === 'unverified' && pointer === '/ports') return false;
  return NOTIFIED.has(status) || ((status === 'unverified' || status === 'unresolved') && code !== undefined);
}
const LISTED = 20;
const CANCELLED = { status: 'pending', message: 'Evaluation was cancelled' } as const;

const describe = ({ path, message, code }: ParamDiagnostic) => `${path}: ${message}${code ? ` (${code})` : ''}`;

/** One console line per status, so a file with thousands of occurrences logs a handful. */
function logDiagnostics(diagnostics: readonly ParamDiagnostic[], log: (line: string) => void): void {
  const byStatus = new Map<ParamDiagnostic['status'], ParamDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    let list = byStatus.get(diagnostic.status);
    if (!list) byStatus.set(diagnostic.status, list = []);
    list.push(diagnostic);
  }
  for (const [status, list] of byStatus) {
    if (list.length === 1) {
      log(`[ifcx-param] ${status} ${describe(list[0])}`);
      continue;
    }
    const shown = list.slice(0, LISTED).map(describe);
    const more = list.length > LISTED ? `\n  … ${list.length - LISTED} more` : '';
    log(`[ifcx-param] ${status}, ${list.length} occurrences:\n  ${shown.join('\n  ')}${more}`);
  }
}

/** Run an IFCX parse with the page's evaluator, then report what it could not evaluate. */
export async function withIfcxParamEvaluation<T>(
  parse: (options: ParamOptions) => Promise<T>,
  { isCurrent = () => true }: IfcxParamEvaluationOptions = {},
): Promise<T> {
  const diagnostics: ParamDiagnostic[] = [];
  const evaluator: ParamOptions['evaluator'] = {
    // A replaced load sends no further requests to the page's one worker and keeps its stored geometry.
    evaluate: async (request) => {
      if (!isCurrent()) return CANCELLED;
      const evaluator = await sessionEvaluator();
      return isCurrent() ? evaluator.evaluate(request) : CANCELLED;
    },
    release: ifcxParamEvaluator.release,
  };
  const result = await parse({ evaluator, onParamDiagnostic: (d) => diagnostics.push(d), retainParametric: true });
  if (!isCurrent()) return result;
  logDiagnostics(diagnostics.filter((d) => !isMatching(d)), (line) => console.warn(line));
  logDiagnostics(diagnostics.filter(isMatching), (line) => console.info(line));
  const badBake = diagnostics.find(d => d.status === 'invalid' && d.code === 'outputDigest');
  const notified = diagnostics.filter(isNotified);
  if (badBake) {
    toast.info(translate('notices.load.badBake', { path: badBake.path }));
    return result;
  }
  if (notified.length > 0) {
    const [first] = notified;
    toast.info(notified.length > 1
      ? translate('notices.load.storedShapesKept', { reason: first.message, more: notified.length - 1 })
      : translate('notices.load.storedShapeKept', { reason: first.message }));
  }
  return result;
}
