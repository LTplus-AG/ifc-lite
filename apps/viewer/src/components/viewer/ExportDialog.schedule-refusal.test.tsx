/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The export dialog says before the export that schedule changes will be left out. */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ScheduleExtraction } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { render, cleanup } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';
import { openExportDialog, shellText } from './export-dialog-scope.test-support';
import { ExportDialog } from './ExportDialog';

const NOTE = /Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file\. Everything else is exported\./;

const schedule: ScheduleExtraction = {
  hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [],
  tasks: [{ expressId: 0, globalId: '0GEN000000000000000001', name: 'Generated', isMilestone: false, childGlobalIds: [],
    productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }],
};

async function openWith(schemaVersion: 'IFC2X3' | 'IFC4', scheduleData: ScheduleExtraction | null): Promise<void> {
  const ifcDataStore = { ...await parseFixtureModel(), schemaVersion };
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion }),
    dirtyModels: new Set(), scheduleData, scheduleIsEdited: false, scheduleSourceModelId: scheduleData ? 'house.ifc' : null });
  openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
}

afterEach(() => { cleanup(); useViewerStore.setState({ scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null }); });

describe('export dialog with schedule changes that cannot be written', () => {
  it('says so for an IFC2X3 export and does not count them as changes of the file', async () => {
    await openWith('IFC2X3', schedule);
    assert.match(shellText(), NOTE);
    assert.doesNotMatch(shellText(), /been modified/);
  });

  it('says nothing for IFC4 and counts them', async () => {
    await openWith('IFC4', schedule);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
    assert.match(shellText(), /been modified/);
  });

  it('says nothing for IFC2X3 without schedule changes', async () => {
    await openWith('IFC2X3', null);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
  });
});
