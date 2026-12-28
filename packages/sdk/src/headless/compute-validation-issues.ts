/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { structuralPhysicalAxes } from '@ifc-lite/create';
import type { IfcDataStore } from '@ifc-lite/parser';
import { validationIssuesWith, type ValidationIssue } from './validation-issues.js';

/** {@link validationIssuesWith} for callers that cannot wait for a package to load. */
export function computeValidationIssues(store: IfcDataStore): ValidationIssue[] {
  return validationIssuesWith(store, structuralPhysicalAxes);
}
