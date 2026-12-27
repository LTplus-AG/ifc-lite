/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Narrow read-only headless entry point (`@ifc-lite/sdk/headless/read`).
 *
 * Exposes read/query, stats, georeferencing read, and async structural
 * validation without pulling in authoring, export, geometry, or mutation
 * packages.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { ValidationIssue } from './validation-issues.js';

export { createHeadlessReadBim, type HeadlessReadBim } from './read-context.js';
export { computeModelStats } from './model-stats.js';
export { filterBuildingElements } from './stats-aggregation.js';
export { readGeoreferencing } from '../georef/read.js';
export type { ValidationIssue };

/**
 * `computeValidationIssues` of `@ifc-lite/sdk/headless/delivery`, loading
 * the checks on first use and `@ifc-lite/create` only for a model whose
 * structural members need it.
 */
export async function computeValidationIssuesAsync(store: IfcDataStore): Promise<ValidationIssue[]> {
  const { needsPhysicalAxes, validationIssuesWith } = await import('./validation-issues.js');
  return validationIssuesWith(
    store,
    needsPhysicalAxes(store) ? (await import('@ifc-lite/create')).structuralPhysicalAxes : undefined,
  );
}
