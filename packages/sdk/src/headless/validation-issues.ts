/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { structuralPhysicalAxes } from '@ifc-lite/create';
import {
  computeValidationIssuesCore,
  NAMED_ELEMENT_BASE_TYPES,
  QUANTIFIABLE_BASE_TYPES,
  namedElementTypes,
  quantifiableTypes,
  type ValidationIssue,
} from './validation-issues-core.js';

export {
  NAMED_ELEMENT_BASE_TYPES,
  QUANTIFIABLE_BASE_TYPES,
  namedElementTypes,
  quantifiableTypes,
  type ValidationIssue,
};

/** Shared structural checks for a parsed store: required entities, storeys,
 * GlobalId uniqueness, naming, schema, quantities, reference integrity, and
 * (as warnings) physical vs structural analysis model consistency (#9668).
 * CLI validation, delivery, tests and harnesses all use these rules. */
export function computeValidationIssues(store: IfcDataStore): ValidationIssue[] {
  return computeValidationIssuesCore(store, structuralPhysicalAxes);
}
