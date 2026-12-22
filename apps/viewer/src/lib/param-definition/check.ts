/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One check of a definition's text: JSON problems first, then the evaluator's
 * load report, every entry with its place in the text. Runs in the worker
 * (`definition-check.worker.ts`); takes the evaluator as a parameter so a test
 * runs the same code on the real wasm without one.
 */

import type { Entry, load } from 'ifcx-param';
import { scanJson, type JsonProblemCode } from './json-scan.js';
import { locateEntry, type TextRange } from './locate.js';

/** `load` leaves the size of its text to the caller; this is the limit the package's own tools apply. */
export const DEFINITION_BYTE_LIMIT = 4 * 1024 * 1024;

export interface DefinitionMessage extends TextRange {
  /** `info`: a construct this evaluator does not cover yet, which is no fault of the document. */
  severity: 'error' | 'info';
  /** 1-based, of `from`. */
  line: number;
  column: number;
  /** A JSON problem, which the UI words; otherwise `message` has the evaluator's own words. */
  problem?: JsonProblemCode;
  message: string;
  code?: string;
  path?: string;
}

export interface DefinitionCheck {
  messages: DefinitionMessage[];
  /** More errors than the evaluator lists: the number it found. */
  errorTotal?: number;
  /** A watchdog stopped the load here, so the document is neither valid nor invalid. */
  pending?: string;
}

export interface DefinitionEvaluator { load: typeof load }

export function exceedsDefinitionLimit(text: string): boolean {
  if (text.length > DEFINITION_BYTE_LIMIT) return true;
  // A UTF-16 unit is at most three bytes, so most documents need no encoding to decide.
  return text.length * 3 > DEFINITION_BYTE_LIMIT && new TextEncoder().encode(text).byteLength > DEFINITION_BYTE_LIMIT;
}

export function checkDefinition(evaluator: DefinitionEvaluator, text: string, documents: readonly string[] = []): DefinitionCheck {
  const place = lineFinder(text);
  const scan = scanJson(text);
  if (!scan.ok) {
    const { code, from, to } = scan.problem;
    return { messages: [{ severity: 'error', from, to, ...place(from), problem: code, message: '' }] };
  }
  const loaded = evaluator.load(text, documents);
  if (loaded.ok) {
    loaded.document.free();
    return { messages: [] };
  }
  const message = (severity: DefinitionMessage['severity']) => (entry: Entry): DefinitionMessage => {
    const range = locateEntry(text, scan.root, entry);
    const { code, path } = entry.diagnostic;
    return { severity, ...range, ...place(range.from), message: detail(entry), ...(code ? { code } : {}), ...(path ? { path } : {}) };
  };
  const errorTotal = loaded.truncated?.['/diagnostics'];
  const pending = loaded.pending?.[0];
  return {
    messages: [...loaded.diagnostics.map(message('error')), ...loaded.unsupported.map(message('info'))]
      .sort((a, b) => a.from - b.from || a.to - b.to),
    ...(errorTotal === undefined ? {} : { errorTotal }),
    ...(pending ? { pending: pending.diagnostic.path ?? detail(pending) } : {}),
  };
}

/** `load at /inputs/a: not a literal`: the UI shows the path itself. */
function detail({ message, diagnostic: { path } }: Entry): string {
  if (!path?.startsWith('#')) return message;
  const marker = ` at ${path.slice(1)}: `;
  const index = message.indexOf(marker);
  return index < 0 ? message : message.slice(index + marker.length);
}

function lineFinder(text: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - starts[low] + 1 };
  };
}

