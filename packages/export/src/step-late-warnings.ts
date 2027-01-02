/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { changedValueDetails } from './changed-integer-values.js';
import { reportRoundedRecords } from './rounded-records.js';
import { legacyLossDetails } from './schema-converter-legacy-losses.js';
import { hasGeorefEdits } from './step-coordinate-options.js';
import type { ExportPass, StepExportOptions } from './step-export-types.js';

/**
 * What can only be said once all records are written: the rounded values of the
 * edited records, and which warning each line about a changed value or lost
 * schedule data is (#14777).
 */
export function reportFinishedRecords(pass: ExportPass): void {
  reportRoundedRecords(pass);
  // One by one: a file can hold more changed values than a call takes arguments.
  for (const detail of changedValueDetails(pass.changedValues)) pass.warningDetails.push(detail);
  for (const detail of legacyLossDetails(pass.enums.legacyLossWarnings())) pass.warningDetails.push(detail);
}

/**
 * `exportToStep` constructs `StepExporter` with no `mutationView`, so entity
 * and property mutations cannot be applied even when `applyMutations: true` is
 * passed (#16104). Keep `StepExporter` itself quiet (callers legitimately pass
 * `view ?? undefined` on unedited models) and warn only when no georef edits
 * are supplied either.
 */
export function warnExportToStepIgnoredMutations(options?: Partial<StepExportOptions>): void {
  if (options?.applyMutations !== true || hasGeorefEdits(options.georefMutations)) return;
  console.warn(
    '[@ifc-lite/export] exportToStep() does not include entity or property mutations even when applyMutations: true is set. '
    + 'Use new StepExporter(store, mutationView).export(...) or bim.export.ifc to include mutations.',
  );
}
