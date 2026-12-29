/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Checks one set of input values with the `ifcx-param` package: the first value the definition rejects, every check
 * that fails, and which inputs are hidden or disabled. Runs in the worker (`values-check.worker.ts`) and makes no
 * geometry. Takes the evaluator as a parameter, so a test runs the same code on the real wasm without a worker.
 */

import type { Document, Entry, FlexValue, load } from 'ifcx-param';
import type { StoredValue } from './definition.js';
import { uiExpressionCopy } from './ui-expression-copy.js';

export interface ValueProblem {
  code?: string;
  /** The input it names. */
  input?: string;
  message: string;
}

export interface ValueReport {
  /** Values or expressions that failed, a failed check apart. */
  problems: ValueProblem[];
  failedChecks: string[];
  hidden: string[];
  disabled: string[];
  /** A watchdog stopped here, so the values are neither valid nor invalid. */
  pending?: string;
}

export interface OpenDefinition { definition: string; documents: readonly string[]; meshes: readonly string[] }
export type StatedValues = Readonly<Record<string, StoredValue>>;
export interface ValuesChecker { check(values: StatedValues): ValueReport; free(): void }

const REPORT_BYTES = 64 * 1024;
const INPUT_PATH = /^#\/inputs\/([^/]+)/;

function problemOf({ message, diagnostic: { code, attribute, path, at } }: Entry): ValueProblem {
  const input = attribute ?? INPUT_PATH.exec(path ?? '')?.[1] ?? INPUT_PATH.exec(at ?? '')?.[1];
  return { message, ...(code ? { code } : {}), ...(input ? { input } : {}) };
}

/** No document survived the watchdog. Keep the reason until the next load. */
function stoppedLoad(pending: string): ValuesChecker {
  return {
    check: () => ({ problems: [], failedChecks: [], hidden: [], disabled: [], pending }),
    free() {},
  };
}

export function openValuesChecker(evaluator: { load: typeof load }, { definition, documents, meshes }: OpenDefinition): ValuesChecker {
  const open = (json: string): Document | string => {
    const loaded = evaluator.load(json, documents, { meshes, maxBytes: REPORT_BYTES });
    if (loaded.ok) return loaded.document;
    const error = loaded.diagnostics[0] ?? loaded.unsupported[0];
    if (!error && loaded.pending?.length) return loaded.pending[0].message;
    throw new Error(error?.message ?? 'The definition does not load');
  };
  const document = open(definition);
  if (typeof document === 'string') return stoppedLoad(document);
  let copy: ReturnType<typeof uiExpressionCopy>;
  let opened: Document | string | undefined;
  try {
    copy = uiExpressionCopy(definition);
    opened = copy && open(copy.json);
  } catch (error) {
    document.free();
    throw error;
  }
  if (typeof opened === 'string') {
    document.free();
    return stoppedLoad(opened);
  }
  const ui = opened;
  return {
    check(stated) {
      const values = stated as Record<string, FlexValue>;
      const { diagnostics, checks, pending } = document.flex(values, { representations: ['Body'], part: 'values', maxBytes: REPORT_BYTES });
      const expressions = ui?.flex(values, { part: 'values', maxBytes: REPORT_BYTES });
      const shown = expressions?.derived ?? {};
      // An expression that fails has no value: its input stays visible and enabled.
      const off = (member: 'enabled' | 'visible') => Object.entries(copy?.outputs ?? {})
        .filter(([name, output]) => output.member === member && shown[name] === false).map(([, { input }]) => input);
      const stopped = pending?.[0] ?? expressions?.pending?.[0];
      return {
        problems: diagnostics.filter(({ diagnostic }) => diagnostic.check === undefined).map(problemOf),
        failedChecks: Object.entries(checks).filter(([, result]) => result === 'fail').map(([id]) => id),
        hidden: off('visible'), disabled: off('enabled'),
        ...(stopped ? { pending: stopped.message } : {}),
      };
    },
    free() {
      document.free();
      ui?.free();
    },
  };
}
