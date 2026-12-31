/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The texts of a schedule go into the IFC file like all others: only characters 32 to 126, and any other one as a
 * `\X2\` or `\X4\` directive. A direct UTF-8 umlaut is read wrongly or refused by other programs, and a direct line
 * break splits the record.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractScheduleOnDemand, IfcParser, type IfcDataStore, type ScheduleExtraction } from '@ifc-lite/parser';
import { spliceScheduleIntoExport } from './export-schedule-splice.js';

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'P',$,$,$,$,$,$);
#11=IFCWALL('0Wall000000000000000001',$,'A',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const TASK = "Lüftung\nEG's \\ 1. OG 🏗";
const NOTE = 'Prüfung\r\n\tÖffnungen';
const SCHEDULE = 'Rohbau – Größe';

const schedule: ScheduleExtraction = {
  hasSchedule: true,
  workSchedules: [{
    expressId: 0, globalId: '0Sched00000000000000001', kind: 'WorkSchedule', name: SCHEDULE, predefinedType: 'PLANNED',
    startTime: '2024-05-01T08:00:00', finishTime: '2024-05-30T17:00:00', taskGlobalIds: ['0Task000000000000000001'],
  }],
  tasks: [{
    expressId: 0, globalId: '0Task000000000000000001', name: TASK, description: NOTE, isMilestone: false,
    predefinedType: 'INSTALLATION', childGlobalIds: [], productExpressIds: [], productGlobalIds: [],
    controllingScheduleGlobalIds: ['0Sched00000000000000001'],
    taskTime: { scheduleStart: '2024-05-01T08:00:00', scheduleFinish: '2024-05-06T17:00:00', scheduleDuration: 'P5D' },
  }],
  sequences: [],
  workCalendars: [{ expressId: 0, globalId: '0Cal0000000000000000001', name: 'Küche', workingTimes: [], exceptionTimes: [] }],
};

const parse = (bytes: Uint8Array): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });

for (const scheduleIsEdited of [false, true]) {
  test(`a${scheduleIsEdited ? 'n edited' : ' generated'} schedule is exported with encoded texts, which read back unchanged`, async () => {
    const source = new TextEncoder().encode(STEP);
    const { content } = spliceScheduleIntoExport({ content: source }, 'm', await parse(source),
      { scheduleData: schedule, scheduleIsEdited, scheduleSourceModelId: 'm', loadedModelCount: 1 }, 'IFC4');
    assert.ok(content instanceof Uint8Array);
    const text = new TextDecoder().decode(content);

    assert.deepEqual(text.match(/[^\n\x20-\x7E]/gu), null, 'only plain characters are in the file');
    assert.match(text, /=IFCTASK\('0Task000000000000000001',\$,'L\\X2\\00FC\\X0\\ftung\\X2\\000A\\X0\\EG''s \\\\ 1\. OG \\X4\\0001F3D7\\X0\\',/);

    const read = extractScheduleOnDemand(await parse(content));
    assert.deepEqual(read.tasks.map(({ name, description }) => ({ name, description })), [{ name: TASK, description: NOTE }]);
    assert.deepEqual(read.workSchedules.map(({ name }) => name), [SCHEDULE]);
    assert.deepEqual(read.workCalendars?.map(({ name }) => name), ['Küche']);
  });
}
