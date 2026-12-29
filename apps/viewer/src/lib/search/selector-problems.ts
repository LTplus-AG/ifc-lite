/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The words for the parts of a selector that make no filter rule (#14911). Loads with the surfaces that show them. */

import { quotedReading, readingRefusal } from '@/lib/reading-refusals';
import type { Refusal } from '@/lib/refusal';
import type { SelectorProblem } from './selector-adapt-helpers.js';

export function selectorProblem({ problem, params, group }: SelectorProblem): Refusal {
  const reason = readingRefusal(`readingRefusal.selector.${problem}`, params);
  return group ? readingRefusal('readingRefusal.selector.group', { ...group, reason }) : reason;
}

/** Several of them as one parameter of a sentence. */
export const selectorProblems = (problems: readonly SelectorProblem[]): Refusal => quotedReading(problems.map(selectorProblem));
