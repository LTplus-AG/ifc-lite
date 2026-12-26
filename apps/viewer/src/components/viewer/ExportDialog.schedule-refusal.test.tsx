/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The export dialog says before the export that schedule changes will be left out. */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult } from '@ifc-lite/geometry';
import { IfcParser, type ScheduleExtraction } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { advance, click, press, render, cleanup, waitFor } from '@/test/render';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';
import { chooseMerged, exportButton, openExportDialog, shellText } from './export-dialog-scope.test-support';
import { ExportDialog } from './ExportDialog';

const NOTE = /Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file\. Everything else is exported\./;

const schedule: ScheduleExtraction = {
  hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [],
  tasks: [{ expressId: 0, globalId: '0GEN000000000000000001', name: 'Generated', isMilestone: false, childGlobalIds: [],
    productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }],
};

const origin = { x: 0, y: 0, z: 0 }, point = { min: origin, max: origin };
/** A model opened on its own is only offered once its geometry is there. */
const noMeshes: GeometryResult = { meshes: [], totalTriangles: 0, totalVertices: 0,
  coordinateInfo: { originShift: origin, originalBounds: point, shiftedBounds: point, hasLargeCoordinates: false } };

async function openWith(schemaVersion: 'IFC2X3' | 'IFC4', scheduleData: ScheduleExtraction | null, onItsOwn = false): Promise<void> {
  const ifcDataStore = { ...await parseFixtureModel(), schemaVersion };
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion }),
    dirtyModels: new Set(), scheduleData, scheduleIsEdited: false, scheduleSourceModelId: scheduleData ? 'house.ifc' : null });
  if (onItsOwn) useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore, geometryResult: noMeshes, scheduleSourceModelId: null });
  openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
}

afterEach(() => { cleanup(); useViewerStore.setState({ scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null, ifcDataStore: null, geometryResult: null }); });

describe('export dialog with schedule changes that cannot be written', () => {
  it('says so for an IFC2X3 export and does not count them as changes of the file', async () => {
    await openWith('IFC2X3', schedule);
    assert.match(shellText(), NOTE);
    assert.doesNotMatch(shellText(), /been modified/);
  });

  it('says and counts the same for a model opened on its own', async () => {
    await openWith('IFC2X3', schedule, true);
    assert.match(shellText(), NOTE);
    assert.doesNotMatch(shellText(), /been modified/);
    cleanup();
    await openWith('IFC4', schedule, true);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
    assert.match(shellText(), /been modified/);
  });

  it('says nothing for IFC4 and counts them', async () => {
    await openWith('IFC4', schedule);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
    assert.match(shellText(), /been modified/);
  });

  /** An IFC4 file with a project and these records. */
  const ifc4 = (records: string) => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\n${records}\nENDSEC;\nEND-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
  const chooseIfc2x3 = async () => {
    const select = [...document.querySelectorAll('[role="combobox"]')].find((node) => node.textContent?.includes('IFC4 (current)'))!;
    press(select, 'ArrowDown'); await advance(10);
    click([...document.querySelectorAll('[role="option"]')].find((node) => /IFC2X3/.test(node.textContent ?? ''))!); await advance(10);
  };
  const TIMES = `#20=IFCTASKTIME($,$,$,.WORKTIME.,'P3D','2024-01-01T08:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#21=IFCTASK('0GUID00000000000000021',$,'Pour',$,$,'T1',$,$,$,.F.,$,#20,.CONSTRUCTION.);`;

  it('says nothing when the schedule of an IFC4 file stops the whole export to IFC2X3', async () => {
    for (const [records, note] of [['', true], [TIMES, false]] as const) {
      const ifcDataStore = await ifc4(records);
      useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion: 'IFC4' }),
        dirtyModels: new Set(), scheduleData: schedule, scheduleIsEdited: false, scheduleSourceModelId: 'house.ifc' });
      openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
      await chooseIfc2x3();
      assert.equal(NOTE.test(shellText()), note, shellText());
      cleanup();
      const exported = exportModelStep({ modelId: 'house.ifc', dataStore: ifcDataStore, options: { schema: 'IFC2X3' }, scheduleState: null });
      if (note) await exported; else await assert.rejects(exported, /IFCTASKTIME has no representation in IFC2X3/);
    }
  });

  it('says before and after a merged export that the schedule changes are not in the file', async () => {
    const MERGED = /Schedule changes are not exported, because a merged file does not include them\. Export the model on its own to keep them\./;
    for (const [schemaVersion, scheduleSourceModelId, note] of [
      ['IFC4', 'annex.ifc', MERGED], ['IFC2X3', 'annex.ifc', NOTE], ['IFC4', 'unloaded.ifc', null],
    ] as const) {
      const ifcDataStore = { ...await parseFixtureModel(), schemaVersion };
      const models = [fixtureModel('house.ifc'), fixtureModel('annex.ifc', { idOffset: 1_000_000 })].map((model) => ({ ...model, ifcDataStore, schemaVersion }));
      useViewerStore.setState({ ...fixtureModels(...models), dirtyModels: new Set(), scheduleData: schedule, scheduleIsEdited: false, scheduleSourceModelId });
      openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
      await chooseMerged();
      getToasts().forEach((item) => dismiss(item.id));
      const check = () => {
        assert.equal(shellText().split('Schedule changes are not exported').length - 1, note ? 1 : 0, shellText());
        if (note) assert.match(shellText(), note);
      };
      check();
      click(exportButton());
      await waitFor(() => downloadedNames().length === 1, 'the merged file did not download');
      assert.match(shellText(), /Merged 2 models/);
      check();
      const errors = getToasts().filter((item) => item.type === 'error');
      assert.equal(errors.length, note ? 1 : 0);
      if (note) assert.match(errors[0].message, note);
      cleanup(); clearDownloads();
    }
  });

  it('says nothing for IFC2X3 without schedule changes', async () => {
    await openWith('IFC2X3', null);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
  });
});
