/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14805: an IFCX file has the model's georeferencing with the edits. What the format cannot hold the dialog says before and
 * after the export, and does not count as a pending change of that file (#14719). For IFC and for the JSON delta, the count
 * says whether that file will hold other georeferencing than the model's own.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { fileBytes, model, OTHER, parseStep, seed } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry.js';
import { parseIfcx } from '@ifc-lite/ifcx';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { ExportDialog } from './ExportDialog.js';
import { chooseMerged } from './export-dialog-scope.test-support';

const WALL = 50;
const EASTING = 2600123.25;
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
const store = () => useViewerStore.getState();
let written: Blob[] = [];

beforeEach(() => {
  written = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
});
afterEach(() => {
  cleanup();
  clearDownloads();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
});

async function openModel(schemaVersion: 'IFC4' | 'IFC5', source = OTHER): Promise<void> {
  seed([model('A', await parseStep(new TextEncoder().encode(source)), { schemaVersion })]);
}
/** The file has its own georeferencing, whose conversion states no Northings. */
const GEOREFERENCED = OTHER.replace('#40=', `#35=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#36=IFCMAPCONVERSION(#20,#35,2600000.,$,400.,1.,0.,0.001);
#40=`);
/** The same with Northings. */
const COMPLETE = GEOREFERENCED.replace('2600000.,$,', '2600000.,1200000.,');
/** Without Northings, turned by 90 degrees. */
const TURNED = GEOREFERENCED.replace('400.,1.,0.,', '400.,0.,1.,');
/** Without Northings, stating neither rotation nor scale; the panel shows 0 degrees and scale 1. */
const NO_ROTATION = GEOREFERENCED.replace('400.,1.,0.,0.001', '400.,$,$,$');
/** IFC2X3, georeferenced by property sets only: Eastings 2600000, CRS EPSG:2056. */
const EPSET = new URL('../../../../../packages/georef-check/fixtures/clean-ifc2x3-epset.ifc', import.meta.url);
/** One edit as the panel makes it: with the value it showed before. */
const editField = (entity: 'projectedCRS' | 'mapConversion', field: string, value: string | number, oldValue?: string | number): void =>
  act(() => { store().setGeorefField('A', entity, field, value, oldValue); });
const undo = (): void => act(() => { store().undo('A'); });
const editGeoref = (): void => act(() => {
  store().setGeorefFields('A', 'projectedCRS', [{ field: 'name', value: 'EPSG:2056' }]);
  store().setGeorefFields('A', 'mapConversion', [
    { field: 'eastings', value: EASTING }, { field: 'northings', value: 1200456.5 }, { field: 'orthogonalHeight', value: 400 },
  ]);
});
const editWall = (): void => act(() => { store().setProperty('A', WALL, 'Pset_WallCommon', 'TypeName', 'Edited type 7'); });

const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
const NOTE = resolve('exportDialog.ifcxGeoref.incomplete');
const NO_CODE = resolve('exportDialog.ifcxGeoref.epsgCode');
const NOTHING = resolve('exportChangesReviewDialog.noPendingChanges');
const count = (n: number): string => resolve('exportDialog.pendingChangesDescription', { count: n, countDisplay: n });
/** How often the dialog shows the note. */
const notes = (note = NOTE): number => shell().split(note).length - 1;
/** The georeferencing in an IFCX file, as our reader sees it. */
async function placeIn(file: string | null) {
  assert.ok(file, 'a file was written');
  return (await parseIfcx(new TextEncoder().encode(file).buffer as ArrayBuffer)).georeferencing;
}
const PLACED = { IfcProjectedCRS: { Name: 'EPSG:2056' }, IfcMapConversion: { Eastings: EASTING, Northings: 1200456.5, OrthogonalHeight: 400, Scale: 1 } };

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
  assert.ok(found, `the button "${label}" renders`);
  return found;
}
function open(changesOnly: boolean): void {
  render(<><ExportDialog surface="ribbon" initialChangesOnly={changesOnly} /><ConfirmDialogHost /></>);
  click(button(resolve('exportDialog.trigger')));
}
/** Run the open dialog's export; the text of the file it downloaded, or null when it refused. */
async function run(expectQuestion = false): Promise<string | null> {
  const question = () => document.querySelector('[role="alertdialog"]');
  click(button(resolve('exportDialog.exportButton')));
  await waitFor(() => !!question() || shell().includes(resolve('exportDialog.resultSuccessTitle')) || shell().includes(NOTHING),
    'the dialog showed neither a question, a success nor the refusal');
  assert.equal(!!question(), expectQuestion, expectQuestion ? 'expected confirmation dialog before IFCX download' : 'unexpected confirmation dialog');
  if (question()) {
    assert.deepEqual(downloadedNames(), [], 'nothing downloaded before consent');
    assert.match(question()!.textContent ?? '', /^Export with wrong sizes or positions\?In the exported file:/);
    click(button('Export anyway'));
    await waitFor(() => shell().includes(resolve('exportDialog.resultSuccessTitle')), 'the dialog did not finish after consent');
  }
  return downloadedNames().length ? written[0].text() : null;
}

describe('georeferencing edits in the export dialog (#14719)', () => {
  it('changes-only IFCX with only georeferencing edits: counts and writes them', async () => {
    await openModel('IFC5');
    editGeoref();
    open(true);
    assert.ok(shell().includes(count(1)));
    const file = await run();
    assert.partialDeepStrictEqual(await placeIn(file), PLACED);
    assert.equal(JSON.parse(file!).data.length, 1, 'the file holds nothing else');
    assert.equal(notes(), 0);
  });

  it('changes-only IFCX with another edit: counts and writes both', async () => {
    await openModel('IFC5');
    editGeoref();
    editWall();
    open(true);
    assert.ok(shell().includes(count(2)));
    const file = await run();
    assert.ok(file?.includes('Edited type 7'), 'the new property value is in the file');
    assert.partialDeepStrictEqual(await placeIn(file), PLACED);
  });

  it('full IFCX: counts and writes the edits', async () => {
    await openModel('IFC5');
    editGeoref();
    open(false);
    assert.ok(shell().includes(count(1)));
    assert.partialDeepStrictEqual(await placeIn(await run()), PLACED);
    assert.equal(notes(), 0);
  });

  it('full IFCX without the edits: writes the place the file states', async () => {
    await openModel('IFC5', COMPLETE);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    open(false);
    click(document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] [role="switch"]')[2]);
    assert.partialDeepStrictEqual(await placeIn(await run()), { IfcMapConversion: { Eastings: 2600000, Northings: 1200000, Scale: 1 } });
  });

  // The members of the room gave the model a place, or took the file's own away. Without the edits, the export has the file's.
  for (const [name, source, room, leftOut] of [
    ['incomplete in the file, complete in the room', GEOREFERENCED, COMPLETE, 1],
    ['complete in the file, cleared in the room', COMPLETE, null, 0],
    ['an EPSG code in the file, none in the room', COMPLETE, COMPLETE.replace('EPSG:2056', 'LV95'), 0],
  ] as const) {
    it(`full IFCX without the edits, in a shared room: the dialog says before the export what the file will lack (${name})`, async () => {
      const inRoom = room === null ? null : extractGeoreferencingOnDemand(await parseStep(new TextEncoder().encode(room)));
      await openModel('IFC5', source);
      const data = store().models.get('A')!.ifcDataStore!;
      data.sourceGeoreferencing = extractGeoreferencingOnDemand(data);
      data.georeferencing = inRoom;
      open(false);
      click(document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] [role="switch"]')[2]);
      assert.deepEqual([notes(), notes(NO_CODE)], [leftOut, 0], 'before the export');
      assert.equal(await placeIn(await run(leftOut === 1)) === undefined, leftOut === 1);
      assert.deepEqual([notes(), notes(NO_CODE)], [leftOut, 0], 'the preview stays and the asked warning is not repeated');
    });
  }

  for (const changesOnly of [true, false]) {
    it(`edits IFCX cannot hold: not counted, and the dialog says why (${changesOnly ? 'changes only' : 'full'})`, async () => {
      await openModel('IFC5');
      editGeoref();
      editField('projectedCRS', 'name', 'LV95', 'EPSG:2056');
      open(changesOnly);
      assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false, 'no pending changes are announced');
      assert.equal(notes(NO_CODE), 1, 'the dialog says so before the export');
      const file = await run(!changesOnly);
      if (changesOnly) assert.equal(file, null);
      else assert.equal(await placeIn(file), undefined);
      assert.equal(notes(NO_CODE), changesOnly ? 2 : 1, changesOnly ? 'the refusal gives the reason' : 'asked before download, not repeated');
    });
  }

  it('IFCX without georeferencing edits, also after undo: no note', async () => {
    await openModel('IFC5');
    act(() => { store().setGeorefField('A', 'projectedCRS', 'name', 'EPSG:2056'); });
    while (store().undoStacks.get('A')?.length) act(() => { store().undo('A'); });
    editWall();
    open(false);
    assert.ok(await run());
    assert.equal(notes(), 0);
  });

  const axis = (degrees: number) => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  const turn = (from: number, to: number): void => act(() => {
    const [x, y] = axis(to), [oldX, oldY] = axis(from);
    store().setGeorefFields('A', 'mapConversion', [{ field: 'xAxisAbscissa', value: x, oldValue: oldX }, { field: 'xAxisOrdinate', value: y, oldValue: oldY }]);
  });
  // Undo and typing the old value back both leave that value in the session's edits. `written`: what an IFC4 export then
  // writes differently from the file, so that it counts there.
  const unchanged: Array<{ name: string; edit: () => void; source?: string; written?: RegExp }> = [
    { name: 'changed and undone', edit: () => { editField('mapConversion', 'eastings', EASTING, 2600000); undo(); } },
    { name: 'changed and typed back', edit: () => { editField('mapConversion', 'eastings', EASTING, 2600000); editField('mapConversion', 'eastings', 2600000, EASTING); } },
    // The panel shows a missing coordinate as 0, and the export writes that 0.
    { name: 'missing in the file, changed and undone', edit: () => { editField('mapConversion', 'northings', 5, 0); undo(); }, written: /#36=IFCMAPCONVERSION\(#20,#35,2600000\.,0\.,/ },
    { name: 'CRS name changed and typed back', edit: () => { editField('projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056'); editField('projectedCRS', 'name', 'EPSG:2056', 'EPSG:21781'); } },
    { name: 'map unit chosen and cleared', edit: () => { editField('projectedCRS', 'mapUnit', 'METRE'); editField('projectedCRS', 'mapUnit', '', 'METRE'); } },
    // The cosine of 90 degrees is 6e-17, not the 0 of the file.
    { name: 'rotation typed back', source: TURNED, edit: () => { turn(90, 30); turn(30, 90); }, written: /#36=IFCMAPCONVERSION\(.*6\.12\d*E-17/i },
    { name: 'default rotation typed back', source: NO_ROTATION, edit: () => { turn(0, 30); turn(30, 0); }, written: /#36=IFCMAPCONVERSION\(.*400\.,1\.,0\.,\$\)/ },
    { name: 'default scale typed back', source: NO_ROTATION, edit: () => { editField('mapConversion', 'scale', 2); editField('mapConversion', 'scale', 1, 2); }, written: /#36=IFCMAPCONVERSION\(.*400\.,\$,\$,1\.\)/ },
  ];
  for (const { name, edit, source = GEOREFERENCED, written: change } of unchanged) {
    it(`a value of the file ${name}: not noted for IFCX, ${change ? 'counted' : 'not counted'} for IFC4`, async () => {
      await openModel('IFC5', source);
      edit();
      assert.ok(store().georefMutations.get('A'), 'the session still holds an entry');
      open(true);
      assert.equal(notes(), 0);
      assert.equal(await run(), null);
      cleanup();
      open(false);
      assert.equal(notes(), 1, 'the file itself states no Northings');
      cleanup();
      clearDownloads();
      written = [];
      await openModel('IFC4', source);
      edit();
      open(false);
      assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), Boolean(change));
      if (change) assert.ok(shell().includes(count(1)));
      const file = await run();
      const records = (text: string | null) => text?.split('\n').filter(line => /=IFC(PROJECTEDCRS|MAPCONVERSION)\(/.test(line)).join('\n');
      if (change) assert.match(records(file) ?? '', change);
      else assert.equal(records(file), records(source), 'the records of the file are unchanged');
    });
  }

  it('an ordinate that completes the rotation of the file is noted for IFCX', async () => {
    // -1 without an ordinate is no rotation; ordinate 0 makes it one of 180 degrees.
    await openModel('IFC5', GEOREFERENCED.replace('400.,1.,0.,', '400.,-1.,$,'));
    editField('mapConversion', 'xAxisOrdinate', 0);
    open(true);
    assert.equal(notes(), 1);
  });

  for (const scope of ['single', 'merged'] as const) {
    it(`property sets only, typed back, exported to IFC4 (${scope}): counted, because new records are written`, async () => {
      const store2x3 = await parseStep(await fileBytes(EPSET));
      const models = [model('A', store2x3, { schemaVersion: 'IFC4' })];
      if (scope === 'merged') models.push(model('B', await parseStep(new TextEncoder().encode(OTHER)), { schemaVersion: 'IFC4' }));
      seed(models);
      editField('mapConversion', 'eastings', EASTING, 2600000);
      editField('mapConversion', 'eastings', 2600000, EASTING);
      editField('projectedCRS', 'name', 'EPSG:21781', 'EPSG:2056');
      editField('projectedCRS', 'name', 'EPSG:2056', 'EPSG:21781');
      open(false);
      if (scope === 'merged') await chooseMerged();
      assert.ok(shell().includes(count(1)), shell());
      const file = await run();
      assert.match(file ?? '', /=IFCPROJECTEDCRS\('EPSG:2056'/);
      assert.match(file ?? '', /=IFCMAPCONVERSION\(#\d+,#\d+,2600000\.,1199650\.,540\./);
    });
  }

  it('JSON delta: a value typed back is counted, because both steps are in the file', async () => {
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    editField('mapConversion', 'eastings', 2600000, EASTING);
    open(true);
    assert.ok(shell().includes(count(1)));
    assert.equal(JSON.parse(await run() ?? '').mutations.length, 2);
  });

  it('JSON delta: an undone value is neither counted nor written', async () => {
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'northings', 5, 0);
    undo();
    open(true);
    assert.equal(shell().includes(resolve('exportDialog.pendingChangesTitle')), false);
    assert.deepEqual(JSON.parse(await run() ?? '').mutations, []);
  });

  it('a value of the file that stays changed is noted, and counted for IFC4', async () => {
    await openModel('IFC5', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    open(true);
    assert.equal(notes(), 1);
    cleanup();
    await openModel('IFC4', GEOREFERENCED);
    editField('mapConversion', 'eastings', EASTING, 2600000);
    open(false);
    assert.ok(shell().includes(count(1)));
  });

  it('IFC4: the edits are counted and written, without the note', async () => {
    await openModel('IFC4');
    editGeoref();
    open(false);
    assert.ok(shell().includes(count(1)));
    const file = await run();
    assert.ok(file?.includes('EPSG:2056') && file.includes(String(EASTING)));
    assert.equal(notes(), 0);
  });
});
