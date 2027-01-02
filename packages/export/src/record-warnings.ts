/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which lines of `stats.warnings` are about single records (#14968). A step
 * that removes records after the export, such as the section cut, needs the ids
 * to drop the lines that no longer apply. They cannot be read back from the
 * text: a name from the file can hold `#20` too.
 */

import type { ExportWarningDetail } from './export-warning-details.js';
import { refGroupFromArg } from './reference-line-filter.js';
import { readStepSlots } from './step-argument-parser.js';

/** One line of `stats.warnings` and a record it is about. A line about several records has one entry for each. */
export interface RecordWarning {
  /** Express id of the record. */
  recordId: number;
  /** The line exactly as in `stats.warnings`. */
  message: string;
  /** The line is about a group of elements and can name only the first few; this is one of them. */
  elementGroup?: true;
}

/** The two lists of a pass a warning about a record goes to. */
export interface WarningSink {
  readonly warnings: string[];
  readonly recordWarnings: RecordWarning[];
  /** Which warning a line is, for those that have a code (#14777). */
  readonly warningDetails?: ExportWarningDetail[];
}

/** Adds `lines` to the warnings, as lines that apply while one of `recordIds` is in the file. */
export function warnAboutRecords(sink: WarningSink, recordIds: readonly number[], ...lines: readonly (string | ExportWarningDetail)[]): void {
  for (const line of lines) {
    const message = typeof line === 'string' ? line : line.message;
    if (typeof line !== 'string') sink.warningDetails?.push(line);
    sink.warnings.push(message);
    for (const recordId of recordIds) sink.recordWarnings.push({ recordId, message });
  }
}

/** Adds `message` to the warnings, as a line about all of `elementIds` together. */
export function warnAboutElements(sink: WarningSink, elementIds: readonly number[], message: string): void {
  sink.warnings.push(message);
  for (const recordId of elementIds) sink.recordWarnings.push({ recordId, message, elementGroup: true });
}

/** The records a left out `line` names that are written without it. `IfcRoot`'s own owner history does not count. */
export function recordsNamedBy(line: string, isOmitted: (id: number) => boolean): number[] {
  const record = readStepSlots(line);
  const slots = record?.type.startsWith('IFCREL') ? record.slots.slice(4) : record?.slots ?? [];
  return slots.flatMap((slot) => refGroupFromArg(slot) ?? []).filter((id) => !isOmitted(id));
}
