/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isIndexableExpressId } from './express-id.js';
import { entityParameters } from './step-entity-parameters.js';
import { STEP_TRIVIA } from './step-trivia.js';

/** `TYPE(inner)` for a positional typed-value attribute, with STEP trivia before `(`. */
export const TYPED_VALUE_RE = new RegExp(`^([A-Z][A-Z0-9_]*)${STEP_TRIVIA}\\((.+)\\)$`, 'is');
const COMPLETE_STEP_REF_RE = /^#(\d+)$/;

/** Unwrap up to `maxDepth` balanced single-argument typed wrappers (`IFCREAL(inner)`), rejecting multi-arg or unbalanced tokens (#14664). */
export function unwrapSingleTypedValue(
  token: string, maxDepth: number, splitItems: (text: string) => string[],
): string | undefined {
  let current = token.trim();
  for (let depth = 0; ; depth++) {
    const match = TYPED_VALUE_RE.exec(current);
    if (!match) return current;
    if (depth >= maxDepth || entityParameters(current, current.indexOf('(') + 1) !== match[2]) return undefined;
    const args = splitItems(match[2]);
    if (args.length !== 1) return undefined;
    current = args[0];
  }
}

/** The express id of a complete indexable STEP reference (`#12`), or `undefined` (#14664). */
export function completeStepRefId(
  token: string, allowTyped: boolean, maxDepth: number, splitItems: (text: string) => string[],
): number | undefined {
  const leaf = allowTyped ? unwrapSingleTypedValue(token, maxDepth, splitItems) : token.trim();
  const match = leaf === undefined ? null : COMPLETE_STEP_REF_RE.exec(leaf);
  const id = match ? Number(match[1]) : -1;
  return isIndexableExpressId(id) ? id : undefined;
}
