/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { changedValueDetails } from './changed-integer-values.js';
import { reportRoundedRecords } from './rounded-records.js';
import { legacyLossDetails } from './schema-converter-legacy-losses.js';
import type { ExportPass } from './step-export-types.js';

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
