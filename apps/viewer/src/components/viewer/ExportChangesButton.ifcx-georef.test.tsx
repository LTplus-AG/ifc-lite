/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14804, #14805: "Export modified IFC" writes georeferencing edits into an IFCX file. What the format cannot hold it says and
 * does not count as exported, while it stays among the edits the user can lose.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, OTHER, parseStep, seed, viewerHost } from '@/test/agent-tools-fixture';
import { registerLocale, resolve, resolveEnglish, setLocale } from '@/i18n/registry.js';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { unexportedEdits } from '@/lib/export/unexported-edits.js';
import { resetFeaturesForTest } from '@/lib/features';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { StepExporter } from '@/lib/export/step-export-runtime';
import { parseIfcx } from '@ifc-lite/ifcx';
import { useViewerStore } from '@/store';
import { collectChangedModels, totalChangeCount } from '@/lib/export/model-changes.js';
import { ChangesPanel } from './ChangesPanel.js';
import { ExportChangesButton } from './ExportChangesButton.js';
import { ExportChangesButtonHost } from './ExportChangesButtonHost.js';
import { paletteExportAvailability } from './palette-export-availability.js';
import { EXPORT_COMMANDS } from './toolbar/export-commands.js';
import { useExportCommands } from './toolbar/useExportCommands.js';

const NOTE = 'The IFCX file gets no georeferencing: the name of the coordinate reference system must contain one EPSG code.';
const NOT_WRITTEN = 'Not all georeferencing edits can be written to the file.';
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
const store = () => useViewerStore.getState();
let written: Blob[] = [];
let said: string[] = [];

beforeEach(() => {
  resetFeaturesForTest();
  written = [];
  said = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
  for (const kind of ['success', 'info', 'error'] as const) {
    mock.method(toast, kind, (message: string) => { said.push(`${kind}: ${message}`); });
  }
});
afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
  resetFeaturesForTest();
});

async function open(...schemas: Array<'IFC4' | 'IFC5'>): Promise<void> {
  const bytes = new TextEncoder().encode(OTHER);
  seed(await Promise.all(schemas.map(async (schemaVersion, i) => model('ABC'[i], await parseStep(bytes), { schemaVersion }))));
}
/** A name an IFC4 file takes and an IFCX file does not. */
const editGeoref = (id: string, name = 'LV95'): void => act(() => {
  store().setGeorefFields(id, 'projectedCRS', [{ field: 'name', value: name }]);
});
const editWall = (id: string): void => act(() => { store().setProperty(id, 50, 'Pset_WallCommon', 'TypeName', 'Edited type 7'); });

const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent?.trim().startsWith(text));
  assert.ok(found, `the button "${text}" renders`);
  return found;
}
/** Open the review; the text of the toolbar button that did. */
function review(): string {
  render(<TooltipProvider><ExportChangesButton surface="ribbon" /><ConfirmDialogHost /></TooltipProvider>);
  const opener = button(resolve('exportChangesButton.buttonLabel'));
  const label = opener.textContent ?? '';
  click(opener);
  return label;
}
const confirm = (): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')]
  .find(node => node.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'))!;
/** `asks`: the viewer asks first, because size and place on the map may be wrong (#16106). */
async function run(asks = false): Promise<string> {
  click(confirm());
  const question = (): Element | null => document.querySelector('[role="alertdialog"]');
  await waitFor(() => said.length > 0 || question() !== null, 'neither a result nor a question');
  assert.equal(question() !== null, asks, question()?.textContent ?? 'no question');
  if (asks) click(button(resolve('section2d.export.omission.continue')));
  await waitFor(() => said.length > 0, 'no result was shown');
  return said.join('\n');
}
const operation = () => dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute',
  { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });

describe('Export modified IFC with georeferencing edits of an IFC5 model (#14804)', () => {
  it('only such edits: the review says why there is nothing to export, and they still count as edits to lose', async () => {
    await open('IFC5');
    editGeoref('A');
    assert.doesNotMatch(review(), /\d/, 'the button announces no number of changes');
    assert.ok(shell().includes(resolve('exportChangesReviewDialog.noPendingChanges')));
    assert.ok(shell().includes(NOTE));
    assert.equal(shell().includes(resolve('exportChangesReviewDialog.emptyStateMessage')), false, 'it does not claim that nothing changed');
    assert.equal(confirm().disabled, true);
    assert.equal(unexportedEdits().count, 1);
    const result = await operation();
    assert.equal(result.isError, true, result.text);
    assert.ok(result.text.includes(NOTE), result.text);
  });

  it('complete edits: counted, written, and no note', async () => {
    await open('IFC5');
    editGeoref('A', 'EPSG:2056');
    act(() => { store().setGeorefFields('A', 'mapConversion', [{ field: 'eastings', value: 2600000 }, { field: 'northings', value: 1200000 }, { field: 'orthogonalHeight', value: 400 }]); });
    assert.match(review(), /1$/);
    assert.match(await run(), /^success: Exported A\.ifcx \(1 change\)$/);
    const { georeferencing } = await parseIfcx(new TextEncoder().encode(await written[0].text()).buffer as ArrayBuffer);
    assert.partialDeepStrictEqual(georeferencing, { IfcProjectedCRS: { Name: 'EPSG:2056' }, IfcMapConversion: { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400 } });
    const { result: { files } } = (await operation()).structured as { result: { files: object[] } };
    assert.partialDeepStrictEqual(files, [{ changes: 1, georeferencing_left_out: false, elements_left_out: [] }]);
  });

  it('beside another edit: only that one is counted and written, and the result says what is missing', async () => {
    await open('IFC5');
    editGeoref('A');
    editWall('A');
    assert.match(review(), /1$/);
    assert.ok(shell().includes(NOTE));
    const result = await run();
    assert.match(result, /^info: Exported A\.ifcx \(1 change\)/);
    assert.equal(result.split(NOTE).length - 1, 1, 'the reason, once');
    const file = await written[0].text();
    assert.equal(/LV95|georeference/.test(file), false);
    const { result: { files } } = (await operation()).structured as { result: { files: object[] } };
    assert.partialDeepStrictEqual(files, [{ changes: 1, georeferencing_left_out: true }]);
  });

  it('beside a changed IFC4 model: exports that one and names why the other is missing', async () => {
    await open('IFC4', 'IFC5');
    editGeoref('A');
    editGeoref('B');
    assert.match(review(), /1$/);
    const result = await run();
    assert.match(result, /Exported 1 of 2 models/);
    assert.ok(result.includes(NOTE));
    assert.match(downloadedNames()[0], /^A_.*\.ifc$/);
    assert.ok((await written[0].text()).includes('LV95'));
  });

  it('an undone edit of a value the file has is no change', async () => {
    const source = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,1.,0.,0.001);\n#40=");
    seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion: 'IFC5' })]);
    act(() => { store().setGeorefField('A', 'mapConversion', 'eastings', 2600005, 2600000); });
    assert.equal(unexportedEdits().count, 1);
    act(() => { store().undo('A'); });
    assert.equal(unexportedEdits().count, 0);
  });

  const CONVERSION = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,1200000.,400.,-1.,$,$);\n#40=");
  const openConversion = async (schemaVersion: 'IFC4' | 'IFC5'): Promise<void> =>
    seed([model('A', await parseStep(new TextEncoder().encode(CONVERSION)), { schemaVersion })]);

  it('an ordinate that completes the rotation of an IFC5 model counts as an edit to lose', async () => {
    await openConversion('IFC5');
    act(() => { store().setGeorefField('A', 'mapConversion', 'xAxisOrdinate', 0); });
    assert.equal(unexportedEdits().count, 1);
    review();
    assert.equal(shell().includes('The IFCX file gets no georeferencing'), false);
  });

  const editFactors = (): void => act(() => {
    store().setGeorefFields('A', 'mapConversion', ['factorX', 'factorY', 'factorZ'].map(field => ({ field, value: 2 })));
  });

  it('factors an IFC4 file cannot hold count as edits to lose, and the review says why there is no file', async () => {
    await openConversion('IFC4');
    editFactors();
    assert.equal(unexportedEdits().count, 1);
    assert.doesNotMatch(review(), /\d/);
    assert.ok(shell().includes(NOT_WRITTEN));
    assert.equal(confirm().disabled, true);
    const result = await operation();
    assert.ok(result.isError && result.text.includes(NOT_WRITTEN), result.text);
  });

  describe('the tooltip of the button gives the reason of the changed models', () => {
    const tooltip = (): string => {
      render(<TooltipProvider delayDuration={0}><ExportChangesButton surface="ribbon" /></TooltipProvider>);
      act(() => { button(resolve('exportChangesButton.buttonLabel')).focus(); });
      return document.querySelector('[role="tooltip"]')?.textContent ?? 'no tooltip';
    };

    it('IFC4', async () => {
      await openConversion('IFC4');
      editFactors();
      assert.equal(tooltip(), NOT_WRITTEN);
    });

    it('IFC5', async () => {
      await openConversion('IFC5');
      editGeoref('A');
      assert.equal(tooltip(), NOTE);
    });

    it('both, once each', async () => {
      const [a, b, c] = await Promise.all([1, 2, 3].map(() => parseStep(new TextEncoder().encode(CONVERSION))));
      seed([model('A', a, { schemaVersion: 'IFC4' }), model('B', b, { schemaVersion: 'IFC5' }), model('C', c, { schemaVersion: 'IFC4' })]);
      act(() => { for (const id of 'AC') store().setGeorefFields(id, 'mapConversion', ['factorX', 'factorY', 'factorZ'].map(field => ({ field, value: 2 }))); });
      editGeoref('B');
      assert.equal(tooltip(), `${NOT_WRITTEN} ${NOTE}`);
    });
  });

  it('factors beside another edit of an IFC4 model: only that one is counted, and the result says what is missing', async () => {
    await openConversion('IFC4');
    editFactors();
    editWall('A');
    assert.match(review(), /1$/);
    const result = await run(true);
    assert.match(result, /^info: Exported A\.ifc \(1 change\)/);
    assert.ok(result.includes(NOT_WRITTEN));
    assert.doesNotMatch(await written[0].text(), /IFCMAPCONVERSIONSCALED/);
  });

  // Whether a file can hold a value is decided per value: one edit can be written in part.
  // The project is in millimetres and the CRS names no map unit, so a new conversion also states METRE and Scale 0.001 (#14602).
  const X4X3 = (source: string): string => source.replace("'IFC4'", "'IFC4X3_ADD2'");
  const NO_CONVERSION = CONVERSION.replace(/#36=.*\n/, '');
  const SCALED = X4X3(CONVERSION).replace(/#36=.*\n/, '#36=IFCMAPCONVERSIONSCALED(#20,#35,2600000.,1200000.,400.,1.,0.,1.,1.,1.,1.);\n');
  const factors = (x: number, y = x, z = x) => ({ factorX: x, factorY: y, factorZ: z });
  const partly: Array<{ name: string; source: string; schema: 'IFC4' | 'IFC4X3'; edits: Record<string, number>; unit?: string; note: boolean; record: RegExp }> = [
    { name: 'Eastings and factors on a plain conversion', source: CONVERSION, schema: 'IFC4', edits: { eastings: 2600005, ...factors(2) },
      note: true, record: /#36=IFCMAPCONVERSION\(#20,#35,2600005\.,1200000\.,400\.,-1\.,\$,\$\);/ },
    { name: 'Eastings and factors on a plain conversion of an IFC4X3 file', source: X4X3(CONVERSION), schema: 'IFC4X3', edits: { eastings: 2600005, ...factors(2) },
      note: true, record: /#36=IFCMAPCONVERSION\(#20,#35,2600005\./ },
    { name: 'factors on an IFC4 file without a conversion', source: NO_CONVERSION, schema: 'IFC4', edits: factors(2),
      note: true, record: /=IFCMAPCONVERSION\(#20,#35,0\.,0\.,0\.,\$,\$,0\.001\);/ },
    { name: 'factors on an IFC4X3 file without a conversion', source: X4X3(NO_CONVERSION), schema: 'IFC4X3', edits: factors(2),
      note: false, record: /=IFCMAPCONVERSIONSCALED\(#20,#35,0\.,0\.,0\.,\$,\$,0\.001,2\.,2\.,2\.\);/ },
    { name: 'factors on an IFC4X3_RC4 file without a conversion, whose schema has no scaled one', source: NO_CONVERSION.replace("'IFC4'", "'IFC4X3_RC4'"), schema: 'IFC4X3', edits: factors(2),
      note: true, record: /=IFCMAPCONVERSION\(#20,#35,0\.,0\.,0\.,\$,\$,0\.001\);/ },
    { name: 'Eastings and factors on a scaled conversion', source: SCALED, schema: 'IFC4X3', edits: { eastings: 2600005, ...factors(2) },
      note: false, record: /#36=IFCMAPCONVERSIONSCALED\(#20,#35,2600005\.,.*,2\.,2\.,2\.\);/ },
    { name: 'Eastings and one factor alone on a scaled conversion, which keeps the other two (#14852)', source: SCALED, schema: 'IFC4X3', edits: { eastings: 2600005, factorX: 2 },
      note: false, record: /#36=IFCMAPCONVERSIONSCALED\(#20,#35,2600005\.,.*,2\.,1\.,1\.\);/ },
    { name: 'one factor alone on a scaled conversion, and nothing else (#14852)', source: SCALED, schema: 'IFC4X3', edits: { factorY: 3 },
      note: false, record: /#36=IFCMAPCONVERSIONSCALED\(#20,#35,2600000\.,1200000\.,400\.,1\.,0\.,1\.,1\.,3\.,1\.\);/ },
    { name: 'Eastings and one factor alone on a plain conversion', source: CONVERSION, schema: 'IFC4', edits: { eastings: 2600005, factorX: 2 },
      note: true, record: /#36=IFCMAPCONVERSION\(#20,#35,2600005\./ },
    { name: 'Eastings and the factors the model already has', source: CONVERSION, schema: 'IFC4', edits: { eastings: 2600005, ...factors(1) },
      note: false, record: /#36=IFCMAPCONVERSION\(#20,#35,2600005\./ },
    { name: 'Eastings and a unit the export cannot write', source: CONVERSION, schema: 'IFC4', edits: { eastings: 2600005 }, unit: 'CUBIT',
      note: true, record: /#36=IFCMAPCONVERSION\(#20,#35,2600005\./ },
  ];
  for (const { name, source, schema, edits, unit, note, record } of partly) {
    it(`${name}: exported and counted as one change, ${note ? 'with' : 'without'} the note`, async () => {
      seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion: schema })]);
      act(() => {
        store().setGeorefFields('A', 'mapConversion', Object.entries(edits).map(([field, value]) => ({ field, value })));
        // Entering such a unit is refused (#14848); one from an older participant in a room can still be pending.
        const pending = store().georefMutations.get('A');
        if (unit) useViewerStore.setState({ georefMutations: new Map([['A', { ...pending, projectedCRS: { ...pending?.projectedCRS, mapUnit: unit } }]]) });
      });
      assert.equal(unexportedEdits().count, 1);
      assert.match(review(), /1$/);
      assert.equal(shell().includes(NOT_WRITTEN), note, 'in the review');
      const result = await run(note);
      assert.match(result, /A\.ifc \(1 change\)/);
      assert.equal(result.includes(NOT_WRITTEN), note, 'in the result');
      assert.match(await written[0].text(), record);
      const { result: { files } } = (await operation()).structured as { result: { files: object[] } };
      assert.partialDeepStrictEqual(files, [{ changes: 1, georeferencing_left_out: note }]);
    });
  }

  it('factors set to the value the model already has are no change', async () => {
    await openConversion('IFC4');
    act(() => { store().setGeorefFields('A', 'mapConversion', Object.entries(factors(1)).map(([field, value]) => ({ field, value }))); });
    assert.equal(unexportedEdits().count, 0);
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /></TooltipProvider>);
    assert.equal(document.querySelector('button'), null, 'nothing to export, so no button');
  });

  for (const schemas of [['IFC5', 'IFC4'], ['IFC4', 'IFC5']] as const) {
    it(`a failed IFC4 export beside an IFC5 model without a file names both reasons (${schemas.join(', ')})`, async () => {
      mock.method(StepExporter.prototype, 'exportAsync', async () => { throw new Error('Disk is full'); });
      mock.method(console, 'error', () => {});
      await open(...schemas);
      editGeoref('A');
      editGeoref('B');
      review();
      const result = await run();
      assert.match(result, /^error: .*Disk is full/);
      assert.ok(result.includes(NOTE), result);
    });

    it(`a partial success names the failure and the omission (${schemas.join(', ')})`, async () => {
      const original = StepExporter.prototype.exportAsync;
      let calls = 0;
      mock.method(StepExporter.prototype, 'exportAsync', async function (this: StepExporter, ...args: Parameters<typeof original>) {
        if (calls++ === 0) throw new Error('Disk is full');
        return original.apply(this, args);
      });
      mock.method(console, 'error', () => {});
      await open(...schemas, 'IFC4');
      for (const id of 'ABC') editGeoref(id);
      review();
      const result = await run();
      assert.match(result, /^info: Exported 1 of 3 models .*Disk is full/);
      assert.ok(result.includes(NOTE), result);
    });
  }

  it('an undone edit of a coordinate the IFC4 file lacks still counts, because the export writes the 0', async () => {
    const source = OTHER.replace('#40=', "#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#36=IFCMAPCONVERSION(#20,#35,2600000.,$,400.,1.,0.,0.001);\n#40=");
    seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion: 'IFC4' })]);
    act(() => { store().setGeorefField('A', 'mapConversion', 'northings', 5, 0); });
    act(() => { store().undo('A'); });
    assert.match(review(), /1$/);
    await run();
    assert.match(await written[0].text(), /#36=IFCMAPCONVERSION\(#20,#35,2600000\.,0\.,/);
  });
});

describe('Export modified IFC with schedule edits of an IFC5 model (#14804)', () => {
  const SCHEDULE_NOTE = resolve('notices.export.scheduleNotInIfcx');
  const setSchedule = (sourceModelId: string | null, tasks = [{ expressId: 0, globalId: 'gen-task-1', name: 'Pour slab', isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }], edited = true): void => {
    act(() => {
      useViewerStore.setState({
        scheduleIsEdited: edited,
        scheduleSourceModelId: sourceModelId,
        scheduleData: { hasSchedule: tasks.length > 0, workCalendars: [], workSchedules: [], sequences: [], tasks },
      });
    });
  };

  it('only schedule edits: review and tooltip say why there is nothing to export, and edits still count to lose', async () => {
    await open('IFC5');
    setSchedule('A');
    assert.doesNotMatch(review(), /\d/, 'the button announces no number of changes');
    assert.ok(shell().includes(resolve('exportChangesReviewDialog.noPendingChanges')));
    assert.ok(shell().includes(SCHEDULE_NOTE), shell());
    assert.equal(shell().includes(resolve('exportChangesReviewDialog.emptyStateMessage')), false);
    assert.equal(confirm().disabled, true);
    assert.equal(unexportedEdits().count, 1);

    cleanup();
    render(<TooltipProvider delayDuration={0}><ExportChangesButton surface="ribbon" /></TooltipProvider>);
    act(() => { button(resolve('exportChangesButton.buttonLabel')).focus(); });
    assert.equal(document.querySelector('[role="tooltip"]')?.textContent, SCHEDULE_NOTE);

    const result = await operation();
    assert.equal(result.isError, true, result.text);
    assert.ok(result.text.includes(SCHEDULE_NOTE), result.text);
  });

  it('schedule edit beside a wall edit on an IFC5 model: only the wall counts and the result names the left-out schedule', async () => {
    await open('IFC5');
    setSchedule('A');
    editWall('A');
    assert.match(review(), /1$/);
    assert.ok(shell().includes(SCHEDULE_NOTE), shell());
    const result = await run();
    assert.match(result, /^info: Exported A\.ifcx \(1 change\)/);
    assert.equal(result.split(SCHEDULE_NOTE).length - 1, 1, result);

    const op = await operation();
    assert.equal(op.isError, false, op.text);
    const { result: payload } = op.structured as { result: { files: object[]; schedule_spliced: boolean; schedule_refused: string | null } };
    assert.partialDeepStrictEqual(payload.files, [{ changes: 1 }]);
    assert.equal(payload.schedule_spliced, false);
    assert.equal(payload.schedule_refused, SCHEDULE_NOTE);
  });

  it('schedule edit on an IFC5 model beside a changed IFC4 model: exports the IFC4 model and names the skipped IFC5 schedule', async () => {
    await open('IFC4', 'IFC5');
    editWall('A');
    setSchedule('B');
    assert.match(review(), /1$/);
    assert.ok(shell().includes(SCHEDULE_NOTE), shell());
    const result = await run();
    assert.match(result, /^error: Exported 1 of 2 models/);
    assert.ok(result.includes(SCHEDULE_NOTE), result);
    assert.match(downloadedNames()[0], /^A_.*\.ifc$/);

    const op = await operation();
    assert.equal(op.isError, false, op.text);
    const { result: payload } = op.structured as { result: { files: Array<{ model_id: string }>; skipped: Array<{ name: string; reason: string }>; schedule_spliced: boolean; schedule_refused: string | null } };
    assert.deepEqual(payload.files.map((file) => file.model_id), ['A']);
    assert.deepEqual(payload.skipped, [{ name: 'B.ifc', reason: SCHEDULE_NOTE }]);
    assert.equal(payload.schedule_spliced, false);
    assert.equal(payload.schedule_refused, SCHEDULE_NOTE);
  });

  it('an emptied schedule on an IFC5 model with no tasks in the file shows no button or note', async () => {
    await open('IFC5');
    setSchedule('A', [], true);
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /></TooltipProvider>);
    assert.equal(document.querySelector('button'), null);
  });

  it('unattributed schedule with two IFC5 models puts the note on the first model and keeps the second exportable', async () => {
    await open('IFC5', 'IFC5');
    setSchedule(null);
    assert.doesNotMatch(review(), /\d/, 'no exportable change yet');
    assert.deepEqual([...document.querySelectorAll('[data-export-dialog-shell] [title]')].map((n) => n.getAttribute('title')), ['A.ifc']);
    assert.equal(shell().split(SCHEDULE_NOTE).length - 1, 1, 'only the first IFC5 model gets the note');
    assert.equal(confirm().disabled, true);
    const refused = await operation();
    assert.equal(refused.isError, true, refused.text);
    assert.ok(refused.text.includes(SCHEDULE_NOTE), refused.text);

    cleanup();
    editWall('B');
    assert.match(review(), /1$/);
    assert.equal(shell().split(SCHEDULE_NOTE).length - 1, 1, 'still only the first IFC5 model carries the note');
    const result = await run();
    assert.match(result, /^error: Exported 1 of 2 models/);
    assert.ok(result.includes(SCHEDULE_NOTE), result);
    assert.match(downloadedNames()[0], /^B_.*\.ifcx$/);

    const op = await operation();
    assert.equal(op.isError, false, op.text);
    const { result: payload } = op.structured as { result: { files: Array<{ model_id: string; changes: number }>; skipped: Array<{ name: string; reason: string }>; schedule_spliced: boolean; schedule_refused: string | null } };
    assert.deepEqual(payload.files.map((file) => [file.model_id, file.changes]), [['B', 1]]);
    assert.deepEqual(payload.skipped, [{ name: 'A.ifc', reason: SCHEDULE_NOTE }]);
    assert.equal(payload.schedule_spliced, false);
    assert.equal(payload.schedule_refused, SCHEDULE_NOTE);
  });

  it('reaches Export modified IFC from ribbon host, Changes panel, menu hook and command palette on a fresh session with only an IFC5 schedule edit (#14804)', async () => {
    await open('IFC5');
    setSchedule('A');
    assert.equal(totalChangeCount(collectChangedModels(store())), 0, 'numeric count stays 0');

    // 1. Ribbon lazy host activates and opens the review with the schedule note.
    render(<TooltipProvider><ExportChangesButtonHost surface="ribbon" /></TooltipProvider>);
    const label = resolve('exportChangesButton.buttonLabel');
    await waitFor(() => [...document.querySelectorAll('button')].some((node) => node.textContent?.trim().startsWith(label)), 'ribbon host did not mount ExportChangesButton');
    const ribbonButton = button(label);
    assert.doesNotMatch(ribbonButton.textContent ?? '', /\d/, 'no numeric badge on ribbon button');
    click(ribbonButton);
    assert.ok(shell().includes(SCHEDULE_NOTE), shell());
    assert.equal(confirm().disabled, true);
    cleanup();

    // 2. Changes panel enables the Export modified IFC trigger and opens the review with the note.
    render(<TooltipProvider><ChangesPanel /></TooltipProvider>);
    const panelButton = button(label);
    assert.equal(panelButton.disabled, false, 'Changes panel trigger is enabled');
    click(panelButton);
    assert.ok(shell().includes(SCHEDULE_NOTE), shell());
    cleanup();

    // 3. Menu command hook enables modified-ifc.
    let menuCommands: ReturnType<typeof useExportCommands> | undefined;
    function MenuHarness() {
      menuCommands = useExportCommands('ribbon');
      return null;
    }
    render(<MenuHarness />);
    const modifiedIfc = menuCommands?.commands.find(({ command }) => command.id === 'modified-ifc');
    assert.ok(modifiedIfc, 'modified-ifc command is registered');
    assert.equal(modifiedIfc.disabled, false, 'menu entry is enabled');
    cleanup();

    // 4. Command palette availability reports available.
    const paletteCommand = EXPORT_COMMANDS.find((command) => command.id === 'modified-ifc');
    assert.ok(paletteCommand, 'palette command exists');
    assert.deepEqual(paletteExportAvailability(paletteCommand), { status: 'available' });

    // Guard: stale __legacy__ schedule owner is ignored while models map is populated.
    setSchedule('__legacy__');
    assert.equal(paletteExportAvailability(paletteCommand).status, 'disabled');
  });

  it('exports.changedModels keeps IFC5 schedule refusals in English when German locale is active (#14804, #14777)', async () => {
    registerLocale('de', (await import('@/i18n/locales/de')).default);
    const englishNote = resolveEnglish('notices.export.scheduleNotInIfcx');
    try {
      await open('IFC5');
      setSchedule('A');
      setLocale('de');

      const refused = await operation();
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(englishNote), refused.text);
      assert.doesNotMatch(refused.text, /Terminplan/);

      await open('IFC4', 'IFC5');
      editWall('A');
      setSchedule('B');
      setLocale('de');
      const partial = await operation();
      assert.equal(partial.isError, false, partial.text);
      const { result: payload } = partial.structured as { result: { skipped: Array<{ name: string; reason: string }>; schedule_refused: string | null } };
      assert.deepEqual(payload.skipped, [{ name: 'B.ifc', reason: englishNote }]);
      assert.equal(payload.schedule_refused, englishNote);
    } finally {
      setLocale('en');
    }
  });
});
