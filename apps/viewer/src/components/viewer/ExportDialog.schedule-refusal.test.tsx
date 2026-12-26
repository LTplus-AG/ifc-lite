/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The export dialog says before the export that schedule changes will be left out. */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, IfcParser, type IfcDataStore, type ScheduleExtraction } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { click, press, render, cleanup, settle, waitFor } from '@/test/render';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { FIXTURE_WALL_A, parseFixtureModel } from './anonymized-export/anonymized-export-fixture.test-support';
import { chooseMerged, exportButton, openExportDialog, shellText } from './export-dialog-scope.test-support';
import { resolve } from '@/i18n/registry.js';
import { ExportDialog } from './ExportDialog';

const NOTE = /Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file\. Everything else is exported\./;
const IFCX_REASON = resolve('notices.export.scheduleNotInIfcx');
const JSON_REASON = resolve('notices.export.scheduleNotInChangesJson');

const schedule: ScheduleExtraction = {
  hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [],
  tasks: [{ expressId: 0, globalId: '0GEN000000000000000001', name: 'Generated', isMilestone: false, childGlobalIds: [],
    productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }],
};

const origin = { x: 0, y: 0, z: 0 }, point = { min: origin, max: origin };
/** A model opened on its own is only offered once its geometry is there. */
const noMeshes: GeometryResult = { meshes: [], totalTriangles: 0, totalVertices: 0,
  coordinateInfo: { originShift: origin, originalBounds: point, shiftedBounds: point, hasLargeCoordinates: false } };

async function parseIfcxFixtureModel(): Promise<{ ifcDataStore: IfcDataStore; wallId: number }> {
  const ifcxBuf = new TextEncoder().encode(JSON.stringify({
    header: { id: 'house', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: 'test', timestamp: '2026-01-01T00:00:00Z' },
    imports: [],
    schemas: {},
    data: [
      { path: 'proj-1', children: { Storey: 'storey-1' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' }, 'bsi::ifc::prop::Name': 'House' } },
      { path: 'storey-1', children: { WallA: 'wall-a' }, attributes: { 'bsi::ifc::class': { code: 'IfcBuildingStorey', uri: '' }, 'bsi::ifc::prop::Name': 'L0' } },
      { path: 'wall-a', attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: '' }, 'bsi::ifc::prop::Name': 'Wall A' } },
    ],
  })).buffer as ArrayBuffer;
  const ifcDataStore = buildIfcxDataStore(await parseIfcx(ifcxBuf), ifcxBuf);
  const wallId = ifcDataStore.getEntitiesByType?.('IfcWall')[0]?.expressId;
  assert.ok(wallId !== undefined, 'IFCX fixture wall exists');
  return { ifcDataStore, wallId };
}

async function openWith(schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5', scheduleData: ScheduleExtraction | null, onItsOwn = false, initialChangesOnly = false): Promise<number> {
  const { ifcDataStore, wallId } = schemaVersion === 'IFC5'
    ? await parseIfcxFixtureModel()
    : { ifcDataStore: { ...await parseFixtureModel(), schemaVersion }, wallId: FIXTURE_WALL_A };
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion, geometryResult: noMeshes }),
    dirtyModels: new Set(), scheduleData, scheduleIsEdited: false, scheduleSourceModelId: scheduleData ? 'house.ifc' : null });
  if (onItsOwn) useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore, geometryResult: noMeshes, scheduleSourceModelId: null });
  openExportDialog(render(<ExportDialog surface="ribbon" initialChangesOnly={initialChangesOnly} />), 'Export IFC');
  return wallId;
}

afterEach(() => {
  cleanup();
  clearDownloads();
  getToasts().forEach((item) => dismiss(item.id));
  useViewerStore.setState({ scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null, ifcDataStore: null, geometryResult: null, georefMutations: new Map(), mutationViews: new Map(), undoStacks: new Map(), redoStacks: new Map() });
});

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

  it('says nothing for IFC4X3 as STEP and counts them (#14804)', async () => {
    await openWith('IFC4X3', schedule);
    assert.doesNotMatch(shellText(), /Schedule changes are not exported/);
    assert.match(shellText(), /been modified/);
  });

  /** An IFC4 file with a project and these records. */
  const ifc4 = (records: string) => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\n${records}\nENDSEC;\nEND-ISO-10303-21;`).buffer as ArrayBuffer, { disableWorkerScan: true });
  const chooseIfc2x3 = async () => {
    const select = [...document.querySelectorAll('[role="combobox"]')].find((node) => node.textContent?.includes('IFC4 (current)'))!;
    press(select, 'ArrowDown');
    let option: Element | undefined;
    await waitFor(() => {
      option = [...document.querySelectorAll('[role="option"]')].find((node) => /IFC2X3/.test(node.textContent ?? ''));
      return option !== undefined;
    }, 'IFC2X3 schema option did not open');
    click(option!);
    await waitFor(() => select.textContent?.includes('IFC2X3') === true, 'IFC2X3 schema option did not apply');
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

  it('says before and after a full IFCX export that schedule changes are left out, without counting them (#14804)', async () => {
    await openWith('IFC5', schedule);
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    assert.doesNotMatch(shellText(), /been modified/);
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'the full IFCX export did not finish');
    assert.equal(downloadedNames().length, 1);
    assert.equal(shellText().split(IFCX_REASON).length - 1, 2, 'shown before export and in the result warnings');
    assert.equal(getToasts().some((item) => item.type === 'info'), true, 'full IFCX with left-out schedule toasts info, not plain success');
    assert.equal(getToasts().some((item) => item.type === 'success'), false);
  });

  it('does not claim everything else is exported on full IFCX when georeferencing is also omitted (#14804)', async () => {
    await openWith('IFC5', schedule);
    act(() => {
      useViewerStore.setState({
        georefMutations: new Map([['house.ifc', { projectedCRS: { name: 'LV95' } }]]),
        mutationVersion: 1,
      });
    });
    await settle();
    await waitFor(() => shellText().includes(resolve('exportDialog.ifcxGeoref.epsgCode')), 'omitted georeferencing note did not appear');
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/, 'must not contradict omitted georeferencing');
  });

  it('keeps the schedule warning visible in the capped warning list when five other IFCX notes are present (#14804)', async () => {
    const stepText = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,#3);",
      '#3=IFCUNITASSIGNMENT((#4));',
      "#4=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell');",
      "#10=IFCOPENINGELEMENT('0GUID00000000000000010',$,'Op',$,$,$,$,$,.OPENING.);",
      "#11=IFCWALLTYPE('0GUID00000000000000011',$,'WT',$,$,$,$,$,$,.STANDARD.);",
      "#12=IFCWALL('0GUID00000000000000012',$,'W1',$,$,$,$,$,.STANDARD.);",
      "#80=IFCQUANTITYLENGTH('Reach',$,$,3.,$);",
      "#81=IFCELEMENTQUANTITY('0GUID00000000000000081',$,'Qto_Mine',$,$,(#80));",
      "#82=IFCRELDEFINESBYPROPERTIES('0GUID00000000000000082',$,$,$,(#12),#81);",
      "#83=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(3.),$);",
      "#84=IFCPROPERTYSET('0GUID00000000000000084',$,'Pset_Mine',$,(#83));",
      "#85=IFCRELDEFINESBYPROPERTIES('0GUID00000000000000085',$,$,$,(#12),#84);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const stepWithNotes = await new IfcParser().parseColumnar(new TextEncoder().encode(stepText).buffer as ArrayBuffer, { disableWorkerScan: true });
    const ifcDataStore = { ...stepWithNotes, schemaVersion: 'IFC5' as const };
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion: 'IFC5', geometryResult: noMeshes }),
      dirtyModels: new Set(),
      scheduleData: schedule,
      scheduleIsEdited: false,
      scheduleSourceModelId: 'house.ifc',
      georefMutations: new Map([['house.ifc', { projectedCRS: { name: 'LV95', mapUnit: 'YARD' } }]]),
      mutationVersion: 1,
    });
    openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
    act(() => { useViewerStore.getState().setProperty('house.ifc', 11, 'Pset_X', 'Code', 'Edited'); });
    await settle();
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'the full IFCX export did not finish');
    const items = [...document.querySelectorAll('[data-export-dialog-shell] details li')].map((li) => li.textContent ?? '');
    assert.equal(items.length, 5, `expected capped list of 5 visible warnings, got: ${JSON.stringify(items)}`);
    assert.equal(items[0], IFCX_REASON, `schedule warning must occupy visible slot 0, got: ${JSON.stringify(items)}`);
  });

  it('refuses changes-only IFCX with only schedule changes and says why (#14804)', async () => {
    await openWith('IFC5', schedule, false, true);
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    assert.doesNotMatch(shellText(), /been modified/);
    click(exportButton());
    const nothing = resolve('exportChangesReviewDialog.noPendingChanges');
    await waitFor(() => shellText().includes(nothing), 'changes-only IFCX did not show refusal');
    assert.equal(downloadedNames().length, 0);
    assert.ok(shellText().includes(`${nothing} ${IFCX_REASON}`), shellText());
  });

  it('counts only the element edit and warns about schedule changes in changes-only IFCX (#14804)', async () => {
    const wallId = await openWith('IFC5', schedule, false, true);
    act(() => { useViewerStore.getState().setProperty('house.ifc', wallId, 'Pset_Test', 'Code', 'Edited'); });
    await settle();
    const oneChange = resolve('exportDialog.pendingChangesDescription', { count: 1, countDisplay: 1 });
    await waitFor(() => shellText().includes(oneChange), 'pending change count did not update');
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'the changes-only IFCX export did not finish');
    assert.equal(downloadedNames().length, 1);
    assert.match(downloadedNames()[0], /_changes\.ifcx$/);
    assert.equal(shellText().split(IFCX_REASON).length - 1, 2, 'shown before export and in the result warnings');
    assert.equal(getToasts().some((item) => item.type === 'info'), true);
    assert.equal(getToasts().some((item) => item.type === 'success'), false);
  });

  it('says nothing for full IFCX when Apply mutations is turned off (#14804)', async () => {
    await openWith('IFC5', schedule);
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    const label = [...document.querySelectorAll('label')].find((node) => node.textContent?.trim() === resolve('exportDialog.applyMutationsLabel'));
    const toggle = label?.parentElement?.querySelector<HTMLButtonElement>('[role="switch"]');
    assert.ok(toggle, 'Apply mutations switch renders');
    click(toggle);
    await waitFor(() => !/Schedule changes are not exported/.test(shellText()), 'Apply mutations toggle did not clear schedule note');
  });

  it('says before and after a changes JSON export (IFC4) that schedule changes are left out, without counting them (#14804)', async () => {
    await openWith('IFC4', schedule, false, true);
    assert.ok(shellText().includes(JSON_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    assert.doesNotMatch(shellText(), /been modified/);
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'the changes JSON export did not finish');
    assert.equal(downloadedNames().length, 1);
    assert.match(downloadedNames()[0], /_changes\.json$/);
    assert.equal(shellText().split(JSON_REASON).length - 1, 2, 'shown before export and in the result warnings');
    assert.equal(getToasts().some((item) => item.type === 'info'), true);
    assert.equal(getToasts().some((item) => item.type === 'success'), false);
  });

  it('counts only the element edit and warns about schedule changes in a changes JSON export (IFC4) (#14804)', async () => {
    await openWith('IFC4', schedule, false, true);
    act(() => { useViewerStore.getState().setProperty('house.ifc', FIXTURE_WALL_A, 'Pset_Test', 'Code', 'Edited'); });
    await settle();
    const oneChange = resolve('exportDialog.pendingChangesDescription', { count: 1, countDisplay: 1 });
    await waitFor(() => shellText().includes(oneChange), 'pending change count did not update');
    assert.ok(shellText().includes(JSON_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'the changes JSON export did not finish');
    assert.equal(downloadedNames().length, 1);
    assert.match(downloadedNames()[0], /_changes\.json$/);
    assert.equal(shellText().split(JSON_REASON).length - 1, 2, 'shown before export and in the result warnings');
    assert.equal(getToasts().some((item) => item.type === 'info'), true);
    assert.equal(getToasts().some((item) => item.type === 'success'), false);
  });

  it('unowned schedule with two IFC5 models names only the first model in ExportDialog (#14804)', async () => {
    const { ifcDataStore } = await parseIfcxFixtureModel();
    const twoModels = [
      { ...fixtureModel('house.ifc'), ifcDataStore, schemaVersion: 'IFC5' as const, geometryResult: noMeshes },
      { ...fixtureModel('annex.ifc', { idOffset: 1_000_000 }), ifcDataStore, schemaVersion: 'IFC5' as const, geometryResult: noMeshes },
    ];
    useViewerStore.setState({
      ...fixtureModels(...twoModels),
      activeModelId: 'house.ifc',
      dirtyModels: new Set(),
      scheduleData: schedule,
      scheduleIsEdited: false,
      scheduleSourceModelId: null,
    });

    // First IFC5 model (changes-only): shows reason before export and refuses with it.
    openExportDialog(render(<ExportDialog surface="ribbon" initialChangesOnly />), 'Export IFC');
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /been modified/);
    click(exportButton());
    const nothing = resolve('exportChangesReviewDialog.noPendingChanges');
    await waitFor(() => shellText().includes(nothing), 'changes-only IFCX did not refuse on first model');
    assert.ok(shellText().includes(`${nothing} ${IFCX_REASON}`), shellText());
    assert.equal(downloadedNames().length, 0);
    cleanup(); clearDownloads(); getToasts().forEach((item) => dismiss(item.id));

    // First IFC5 model (full): shows note before export and warns after export.
    openExportDialog(render(<ExportDialog surface="ribbon" />), 'Export IFC');
    assert.ok(shellText().includes(IFCX_REASON), shellText());
    assert.doesNotMatch(shellText(), /Everything else is exported/);
    click(exportButton());
    await waitFor(() => shellText().includes(resolve('exportDialog.resultSuccessTitle')), 'full IFCX did not finish on first model');
    assert.equal(shellText().split(IFCX_REASON).length - 1, 2, 'shown before export and in result warnings');
    assert.equal(getToasts().some((item) => item.type === 'info'), true);
    cleanup(); clearDownloads(); getToasts().forEach((item) => dismiss(item.id));

    // Second IFC5 model: does not carry the note (first model owns the unattributed schedule).
    useViewerStore.setState({ activeModelId: 'annex.ifc' });
    openExportDialog(render(<ExportDialog surface="ribbon" initialChangesOnly />), 'Export IFC');
    assert.equal(shellText().includes(IFCX_REASON), false, shellText());
    click(exportButton());
    await waitFor(() => shellText().includes(nothing), 'changes-only IFCX did not refuse on second model');
    assert.equal(shellText().includes(IFCX_REASON), false, shellText());
  });
});
