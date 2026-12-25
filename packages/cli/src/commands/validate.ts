/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-export barrel for `validateCommand` and the synchronous structural
 * validation helpers (`computeValidationIssues`, etc.) consumed by callers
 * and tests. CLI dispatch imports `./validate-command.js` directly to avoid
 * eagerly pulling `@ifc-lite/sdk/headless/delivery` (`@ifc-lite/create`).
 */

export { validateCommand } from './validate-command.js';
export {
  computeValidationIssues,
  namedElementTypes,
  quantifiableTypes,
  NAMED_ELEMENT_BASE_TYPES,
  QUANTIFIABLE_BASE_TYPES,
  type ValidationIssue,
} from '@ifc-lite/sdk/headless/delivery';
