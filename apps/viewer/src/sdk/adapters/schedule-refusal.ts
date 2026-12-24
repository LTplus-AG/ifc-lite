/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * When a schedule must not be written into an exported file.
 *
 * The writer only knows the records of IFC4 and later. In an IFC2X3 file they
 * are invalid. The reader leaves out the dates of an IFC2X3 schedule, so
 * writing an edited one again would lose them in a file of any version.
 */

import { resolve as translate } from '@/i18n/registry';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

/** Text keys, so that the reason and what the person reads cannot differ. */
export type ScheduleRefusal = 'notices.export.scheduleNotInIfc2x3' | 'notices.export.scheduleDatesFromIfc2x3' | 'notices.export.scheduleNotInMerged';

/** The edits of the model that the export applies: a script can have added or deleted records of the schedule. */
export type ExportView = MutablePropertyView | null | undefined;

/** Whether the exported model has a record of one of these types. */
export const hasRecordOf = (types: readonly string[], source: Pick<IfcDataStore, 'entityIndex'>, view: ExportView): boolean =>
  !iterateEffectiveEntityIds(source, view, types).next().done;

const SCHEDULE_TYPES = ['IFCTASK', 'IFCWORKSCHEDULE', 'IFCWORKPLAN'];

/** Why the pending changes of a schedule cannot be written, or null when they can. */
export function scheduleRefusal(
  writtenSchema: string,
  source: Pick<IfcDataStore, 'schemaVersion' | 'entityIndex'>,
  scheduleIsEdited: boolean,
  view: ExportView,
): ScheduleRefusal | null {
  if (/^IFC2X3/i.test(writtenSchema)) return 'notices.export.scheduleNotInIfc2x3';
  // Only an edited schedule replaces the one in the file; a new one is added next to it.
  // The edited one can also hold tasks of the file that a script has deleted since: without `view` those count too.
  const replacesSource = scheduleIsEdited && source.schemaVersion === 'IFC2X3'
    && [view, null].some((edits) => hasRecordOf(SCHEDULE_TYPES, source, edits));
  return replacesSource ? 'notices.export.scheduleDatesFromIfc2x3' : null;
}

/** Records of a schedule from IFC4 on that stop a whole export to IFC2X3: the converter has no form for them. */
const STOPS_IFC2X3 = ['IFCTASKTIME', 'IFCTASKTIMERECURRING', 'IFCLAGTIME', 'IFCWORKTIME', 'IFCRECURRENCEPATTERN', 'IFCTIMEPERIOD', 'IFCEVENTTIME', 'IFCRESOURCETIME'];

/** Whether an IFC2X3 export of this file writes nothing at all, so that a message on what is left out would be wrong. */
export function scheduleStopsIfc2x3(source: Pick<IfcDataStore, 'entityIndex'>, view: ExportView): boolean {
  return hasRecordOf(STOPS_IFC2X3, source, view);
}

/** The message for a file that has everything except the changes of the schedule. */
export function scheduleRefusalNotice(refusal: ScheduleRefusal): string {
  // The reason for a merged file already says how to keep the changes.
  if (refusal === 'notices.export.scheduleNotInMerged') return translate(refusal);
  return `${translate(refusal)} ${translate('notices.export.everythingElse')}`;
}
