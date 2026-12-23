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
import type { IfcDataStore } from '@ifc-lite/parser';

/** Text keys, so that the reason and what the person reads cannot differ. */
export type ScheduleRefusal = 'notices.export.scheduleNotInIfc2x3' | 'notices.export.scheduleDatesFromIfc2x3';

const SCHEDULE_TYPES = ['IFCTASK', 'IFCWORKSCHEDULE', 'IFCWORKPLAN'];

/** Why the pending changes of a schedule cannot be written, or null when they can. */
export function scheduleRefusal(
  writtenSchema: string,
  source: Pick<IfcDataStore, 'schemaVersion' | 'entityIndex'>,
  scheduleIsEdited: boolean,
): ScheduleRefusal | null {
  if (/^IFC2X3/i.test(writtenSchema)) return 'notices.export.scheduleNotInIfc2x3';
  // Only an edited schedule replaces the one in the file; a new one is added next to it.
  const replacesSource = scheduleIsEdited && source.schemaVersion === 'IFC2X3'
    && SCHEDULE_TYPES.some((type) => (source.entityIndex.byType.get(type)?.length ?? 0) > 0);
  return replacesSource ? 'notices.export.scheduleDatesFromIfc2x3' : null;
}

/** The message for a file that has everything except the changes of the schedule. */
export function scheduleRefusalNotice(refusal: ScheduleRefusal): string {
  return `${translate(refusal)} ${translate('notices.export.everythingElse')}`;
}

/** The schema the header of a STEP file names. */
export function stepFileSchema(stepText: string): string {
  const header = stepText.slice(0, stepText.indexOf('ENDSEC;'));
  return /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i.exec(header)?.[1] ?? '';
}
