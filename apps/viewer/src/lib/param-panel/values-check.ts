/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Checks one set of input values with the `ifcx-param` package: the first value the definition rejects, every check
 * that fails, and which inputs are hidden or disabled. Runs in the worker (`values-check.worker.ts`) and makes no
 * geometry. Takes the evaluator as a parameter, so a test runs the same code on the real wasm without a worker.
 */

import type { Entry, FlexValue, FlexValues, load } from 'ifcx-param';
import type { StoredValue } from './definition.js';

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
  const loaded = evaluator.load(definition, documents, { meshes, maxBytes: REPORT_BYTES });
  if (!loaded.ok) {
    const error = loaded.diagnostics[0] ?? loaded.unsupported[0];
    if (!error && loaded.pending?.length) return stoppedLoad(loaded.pending[0].message);
    throw new Error(error?.message ?? 'The definition does not load');
  }
  const { document } = loaded;
  let lastUi: FlexValues['ui'];
  return {
    check(stated) {
      const values = stated as Record<string, FlexValue>;
      const { diagnostics, checks, pending, ui } = document.flex(values, { representations: ['Body'], part: 'values', maxBytes: REPORT_BYTES });
      // A rejected value or a watchdog can leave UI expressions unevaluated. Keep the last
      // layout then. A missing member in a fresh result keeps that input in reach.
      if (ui !== undefined) lastUi = ui;
      const off = (member: 'enabled' | 'visible') => Object.entries(lastUi ?? {})
        .filter(([, flags]) => flags[member] === false).map(([input]) => input);
      return {
        problems: diagnostics.filter(({ diagnostic }) => diagnostic.check === undefined).map(problemOf),
        failedChecks: Object.entries(checks).filter(([, result]) => result === 'fail').map(([id]) => id),
        hidden: off('visible'), disabled: off('enabled'),
        ...(pending?.length ? { pending: pending[0].message } : {}),
      };
    },
    free() {
      document.free();
    },
  };
}
