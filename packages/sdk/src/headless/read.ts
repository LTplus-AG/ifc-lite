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
import type { ValidationIssue } from './validation-issues-core.js';

export { createHeadlessReadBim, type HeadlessReadBim, type HeadlessReadBimOptions } from './read-context.js';
export { createQueryAdapter, expandTypes, isProductType } from './backend-query.js';
export { computeModelStats, type ModelStatsBim } from './model-stats.js';
export { filterBuildingElements } from './stats-aggregation.js';
export { readGeoreferencing } from '../georef/read.js';
export type { GeoreferencingState } from '../georef/types.js';
export type { ValidationIssue } from './validation-issues-core.js';

/**
 * Async structural validation: runs the exact same checks as
 * `computeValidationIssues`, deferring `@ifc-lite/create` unless the model
 * actually declares an `IfcStructuralCurveMember*`.
 */
export async function computeValidationIssuesAsync(store: IfcDataStore): Promise<ValidationIssue[]> {
  const { computeValidationIssuesCore, hasStructuralCurveMember } = await import('./validation-issues-core.js');
  const resolvePhysicalAxes = hasStructuralCurveMember(store) && store.schemaVersion !== 'IFC5'
    ? (await import('@ifc-lite/create')).structuralPhysicalAxes
    : undefined;
  return computeValidationIssuesCore(store, resolvePhysicalAxes);
}
