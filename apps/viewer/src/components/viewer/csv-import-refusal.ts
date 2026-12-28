/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { MutationGuardError, type CsvImportFailure, type ImportStats } from '@ifc-lite/mutations';
import { quotedReading, readingRefusal } from '@/lib/reading-refusals';
import { refusalFrom, type Refusal } from '@/lib/refusal';

/** Why a CSV import did not write all rows, or not into the undo history (#14911). */
export function csvImportRefusal(result: Pick<ImportStats, 'errors' | 'failures' | 'mutationsCreated'>): Refusal | null {
  if (result.errors.length === 0) return null;
  const reason = result.errors.join('\n');
  const { failures = [] } = result;
  if (failures.length === 0) return { reason };
  const worded = failures.map(({ during, error }: CsvImportFailure) => {
    if (during === 'onApplied') return readingRefusal('readingRefusal.csv.undo', { reason: refusalFrom(error) });
    // Rows written before the role changed are in the model, so this may only be said when there are none.
    if (error instanceof MutationGuardError && result.mutationsCreated === 0) return readingRefusal('readingRefusal.csv.denied');
    return readingRefusal('readingRefusal.csv.stopped', { reason: refusalFrom(error) });
  });
  return { reason, message: quotedReading(worded).message };
}
