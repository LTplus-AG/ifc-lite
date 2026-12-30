/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The last word on a row of the import: the evaluator takes its cells as the values of the definition. */

import type { Document, FlexValue } from 'ifcx-param';
import { all, describe, failedChecks, MAX_BYTES, type Check } from '../param/evaluate.js';
import type { Finding } from '../param/finding.js';
import type { Cell } from './row.js';

/** Evaluates the cells of one row in every representation. A check that only warns refuses nothing. */
export function evaluateRow(document: Document, cells: Readonly<Record<string, Cell>>, representations: string[], checks: ReadonlyMap<string, Check>): { problems: Finding[]; notes: Finding[] } {
  const values: Record<string, FlexValue> = {};
  for (const [id, cell] of Object.entries(cells)) if (cell !== null) values[id] = cell;
  const result = document.flex(values, { representations, part: 'values', maxBytes: MAX_BYTES });
  const { problems, notes } = failedChecks(result, checks);
  for (const entry of all(result)) {
    if (entry.diagnostic.check === undefined) problems.push({ code: 'evaluation', path: entry.diagnostic.path, message: describe(entry) });
  }
  if (problems.length === 0 && result.sourceHash === undefined) problems.push({ code: 'evaluation', message: 'the evaluator gave no result' });
  return { problems, notes };
}
